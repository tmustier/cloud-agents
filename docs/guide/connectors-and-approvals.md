# Connectors, Google Workspace & Approvals

> **Snapshot notice:** Describes `cloud-agents` as of commit `9948ccd2`.

Agents connect to external SaaS tools over remote MCP servers. All OAuth tokens and API keys stay in your `Control` Durable Object, every MCP request goes through stateless `Egress` pinned strictly to the connector's origin, and mutating actions can require explicit human approval before running.

## Connector tiers & access modes

Every connector runs in one of three access modes (`src/connector-policy.ts`):

- **`read` (Read only):** Only read tools are exposed to agents.
- **`write` (Asks first):** Read tools and explicitly safe `free` tools (such as creating or updating email drafts) run immediately; all other tools pause for an owner approval card.
- **`open` (Full access):** Every non-blocked tool runs without asking (unless the remote server itself prompts for confirmation).

| Tier | Examples | Count | Default access | Notes |
| --- | --- | --- | --- | --- |
| **Built-in connectors** | Linear, Notion, Granola, Monaco, Superhuman | 5 | Linear/Notion/Granola: `open`; Monaco: `read`; Superhuman: `write` | Rules are defined in `src/connector-policy.ts` (Superhuman account-admin tools are blocked; drafts/reminders are `free`). Built-in access levels are fixed in code. |
| **OAuth MCP directory** | 151 general SaaS MCP servers + 8 Google Workspace services | 159 (164 listed total) | `write` (Asks first) | One-press connect from **Settings → Connections** or `cloud-agents connectors directory`. Access mode is configurable per connection. |
| **Custom MCP servers** | Any `https://` MCP server | Unlimited | `write` (Asks first) | Added via URL with `oauth` or `bearer` auth (`cloud-agents connectors add`). |

### How read vs. write classification works

`isRead()` checks:
1. Mail-send verbs (`send_*`, `reply`, `forward` on Gmail/Superhuman) are **never** classified as read.
2. MCP tool annotations (`readOnlyHint: true` → read; `readOnlyHint: false` or `destructiveHint: true` → write).
3. Fallback verb matching (`get`, `list`, `search`, `find`, `fetch`, `read`, `query`, `view`, `describe`, `lookup`, `retrieve`, `show`, `count`).

Because classification depends in part on the server's own tool metadata, connect only MCP servers you trust.

### Serialized OAuth refresh

When an upstream MCP server returns `401`, `Egress` asks `Control.refreshConnectorBearer()` to rotate the token under a **per-connector lock**. Concurrent `401` responses share one refresh instead of invalidating rotating refresh tokens, and `Egress` retries the request once with the fresh token.

## Google Workspace MCP & custom Gmail Send button

The directory includes 8 official Google Workspace MCP services: **Gmail, Google Calendar, Google Drive, Google Docs, Google Sheets, Google Slides, Google Tasks, and Google Contacts**. Because Google requires a user-owned OAuth client, Settings guides you through creating your own Google OAuth app once and reusing it across services.

Gmail connections add two platform enhancements:
- **Attachment downloads (`save_attachments`):** Google's Gmail MCP lists attachments without returning file bytes, so `cloud-agents` automatically exposes a `save_attachments` helper alongside `get_message` and `get_thread` that fetches attachments via `Egress`.
- **Optional dedicated Gmail Send button (`src/gmail-sender.ts`):** Configure a separate OAuth sign-in (`gmail.compose` scope only) under **Settings → Connections → Gmail**. Agents have **no tool or access** to this token. When you approve a Gmail draft:
  1. `Control` verifies the draft's `messageId` still matches the approved version.
  2. Original links are restored in the RFC 822 message (avoiding MCP link rewriting).
  3. An atomic single-use claim ensures the approval can never send twice.
  4. The Worker sends the draft directly via Gmail's multipart upload API.

## Approval cards & durable delivery

Four categories of actions pause on a durable `Approval` signal (`src/approvals.ts`):

1. **Connector mutations** on `write` ("Asks first") connections (including email sends).
2. **`type_secret` calls** on secrets configured with `--approve` / **Ask me each time**.
3. **Global or overwrite `keep_secret`** calls.
4. **Antigravity agents starting work on a paired `runner:*` machine.**

```mermaid
sequenceDiagram
  participant Agent as Agent DO (PiHarness)
  participant Ctrl as Control DO
  participant UI as Web PWA / Slack / Pi / CLI
  participant Egress as Stateless Egress
  participant Ext as Upstream Service / Gmail

  Agent->>Ctrl: requestApproval(agentId, taskId, SHA-256 version, draft preview)
  Note over Agent: beforeTool returns sleep on Approval signal (24h TTL)
  Ctrl->>UI: Push approval card (exact args / full email preview)
  UI->>Ctrl: Owner clicks Approve (or Edit & Send / Refuse)
  Ctrl->>Agent: Deliver Approval signal (exact version digest)
  Agent->>Ctrl: Record receipt (delivered_at stamped)
  alt Approved
    Agent->>Egress: Execute tool (or Worker sends via Gmail Send button)
    Egress->>Ext: Authenticated HTTPS call
    Ext-->>Agent: Result
  else Refused / Written over / Expired (24h)
    Agent-->>Agent: Tool blocked with owner's reason
  end
```

Key properties of approval cards:
- **Exact-version binding:** The approval key is a SHA-256 digest of `(tool, argumentsJson, draftJson)`. For saved email drafts, the platform fetches and snapshots the draft before presenting the card so you approve the exact recipients, subject, body, and attachments.
- **Inline email editing:** On the Web PWA, you can edit an email directly on the approval card; the diff (`MailEdit`) is recorded and applied so the agent learns what actually went out.
- **Message-to-override:** Writing a message to the agent while a card is open puts the card aside cleanly (`overtaken`) so the agent can revise and ask again.
- **Crash-safe receipts:** If `Control` records a decision but misses the acknowledgement from `Agent`, `approvalReceipts` and retry logic reconcile delivery without double-executing writes (`test/approval-delivery.test.ts`).

<p align="center">
  <img src="../media/mobile-approval.png" alt="Exact-action email approval card with inline Edit" width="240" />
  <img src="../media/mobile-connections.png" alt="Settings → Connections in dark mode" width="240" />
</p>

## Agent-assisted connection setup

When you ask an agent to connect a new service (such as setting up a Google OAuth client or signing into a connector):

1. **`keep_secret` (`app` mode):** If the service needs your own OAuth app, the agent fills out the provider's console in sandbox Chrome, leaves the final button to `keep_secret`, and the platform captures the Client ID and Client Secret directly into `Control` while masking the secret on screen with dots.
2. **`connect_account`:** Opens the service's OAuth flow in sandbox Chrome through that app.
3. **`ask_owner` (`connect` card):** Whenever the service requires your password, passkey, or personal device consent, the agent hands you a one-tap sign-in card in Focus/chat so you can complete authentication on your phone or laptop without exposing your credentials to the sandbox. Once the callback lands in `Directory` → `Control`, the agent is notified automatically.
