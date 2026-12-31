# `cloud-agents` MCP Server — Audit & Design

> **Purpose:** Architecture and surface design for the `cloud-agents` local stdio and remote Streamable HTTP MCP server.
> Answers *"what can a user's local coding agent already do in practice?"*, compares local stdio vs. remote HTTP MCP architectures, defines the full tool/resource/prompt surface and secret-hygiene model aligned with [`SECURITY.md`](../SECURITY.md), and lays out the phased implementation.

---

## 1. Executive Answer: What We Already Have in Practice vs. What's Missing

**Short answer:** `cloud-agents` **does not** currently expose an MCP server for a user's local coding agent (Claude Code, Codex, Cursor, Pi, Antigravity, Windsurf) or remote MCP clients.

In practice, a local coding agent **with shell access** can already perform a large portion of post-deploy administration and fleet work by invoking [`cli/cloud-agents.ts`](../cli/cloud-agents.ts), [`scripts/deploy.sh`](../scripts/deploy.sh), and `wrangler`. However, CLI-only operation falls short in **seven concrete areas** that directly affect first-time open-source onboarding, security, and everyday ergonomics:

1. **Discoverability & packaging:** `package.json` is `"private": true` and exposes `"bin": { "cloud-agents": "./cli/cloud-agents.ts" }`. A coding agent working in another repository has no built-in way to discover `cloud-agents`, must parse 150+ lines of prose `--help`, must obey positional-argument rules (`start`/`send` require options before positional text or `--`), and must scrape tab-delimited text output (most CLI commands have no `--json` mode).
2. **Secret hygiene during onboarding and admin:** Passing secrets via CLI arguments (`cloud-agents config <url> <API_TOKEN>`, `cloud-agents slack-config --bot-token ... --signing-secret ...`) or reading raw tokens printed to stdout (`tokens create`, `runners add` without `--save`) puts raw credentials directly into the local coding agent's LLM context window and persisted chat transcripts. Interactive hidden prompts (`cli/secrets.ts` `askHidden`, `cli/login.ts` TTY prompts) fail or hang inside non-TTY agent shells, pushing agents toward unsafe `echo "$SECRET" | ...` workarounds.
3. **Pre-deploy onboarding & diagnostics:** First-time deployment requires coordinating ~8 steps across Node `26.15.1`, Wrangler auth, Docker `linux/amd64` (including Colima Rosetta/snapshotter pitfalls), `.env` validation (avoiding reserved owner names like `owner`/`admin` and invalid `PORTAL_DOMAIN` values), secret-safe generation & backup of `API_TOKEN` + `PROFILE_KEY`, `scripts/deploy.sh`, CLI config, first model credential, and smoke-test verification. There is no `doctor` or guided onboarding surface.
4. **30+ Worker API endpoints have no CLI command:** File upload/delete (`POST /files`, multipart `/files/parts`, `DELETE /files/:id`), listing models/rate limits (`GET /models`, `GET /limits`), custom providers (`POST/DELETE /providers`), changing an existing agent's model/thinking/speed (`POST /agents/:id/settings`) or name (`POST /agents/:id/name`), answering/skipping `ask_owner` questions (`POST /agents/:id/messages` with `answers`, `/skip`), editing an email before approval (`POST /approvals/:key` with `edit`), `retry`/`compact`/`pin`/`later`/`seen`, full-text `GET /search`, smart routing (`POST /said`), `usage-report`/`bills`/cost settings, `portals`/`desktop`, `GET /repositories`, `GET /revision`, Gmail sender OAuth (`/connectors/:id/sender`), connector access-mode updates, and `sandbox-provider/trial`.
5. **Real-time waiting & shell timeouts:** `cloud-agents start --wait` and `wait` block indefinitely in a 25 s long-poll loop. Local coding agents typically enforce 30–120 s shell command timeouts, killing waits early, and receive no structured signal when an agent pauses for approval or an `ask_owner` question.
6. **Structured data & bounded context:** `cloud-agents sql` outputs ASCII tables rather than JSON rows; `cloud-agents log` dumps the entire transcript unbounded (overflowing local context windows on long sessions); `cloud-agents diff` emits raw text with no file/stat summary; entry images (`GET /agents/:id/entries/:id/images/:idx`) cannot be returned as image blocks.
7. **No-bash / hosted / mobile MCP clients:** Clients without local shell execution (Claude Desktop, ChatGPT, web/mobile MCP hosts, sandboxed IDE agents) cannot invoke `cli/cloud-agents.ts` at all.

---

## 2. Detailed Audit of Existing Surfaces

### 2.1 Existing CLI (`cli/`)

| File | Role |
| --- | --- |
| `cli/cloud-agents.ts` | Main 1,731-line CLI entrypoint. Reads `~/.config/cloud-agents/config.json` (`0600`, inside `0700` dir) or `CLOUD_AGENTS_URL` + `CLOUD_AGENTS_TOKEN` (both required together). Saves runner credentials in `~/.config/cloud-agents/runners/<id>.json` (`0600`). |
| `cli/login.ts` | Interactive provider OAuth / device-code flow (`POST /logins`, polling `GET /logins/:id`; needs TTY when a provider prompts). |
| `cli/secrets.ts` | Reads secret/card values from `--value-cmd`, stdin pipe, or hidden TTY prompt on stderr (`askHidden`). Already avoids CLI-arg secret passing for `secrets set` and `creds key`. |
| `cli/shell.ts` | Raw-mode TTY WebSocket PTY client to `GET /agents/:id/terminal`. |
| `cli/runner.ts` + `cli/network.ts` | Outbound local runner daemon (`WSS /runners/:id/connect`) with optional `--share-network` HTTP/CONNECT proxy blocking private/RFC1918 IPs. |

**What the CLI already covers well:** `config`, `whoami`, `workspace`, `users`, `tokens`, `projects`, `mv`, `login`, `creds` (`push`/`key`/`github`/`rm`), `slack-config`, `secrets`, `details`, `instructions`, `connectors` (`directory`/`add`/`connect`/`accounts`/`disconnect`, `connector-tools`), `approvals`/`approve`/`refuse`, `start`, `ls`, `share`, `status`, `log`, `diff`, `send`, `wait`, `abort`, `stop`, `archive`/`restore`, `watches`, `schedules`, `sandbox-provider`, `profiles`/`profile`, `network`, `shell`, `checkpoint-sandbox`, `use-previous-backup`, `stop-sandbox`, `setups`, `egress`, `runners`/`runner start`, `jobs`, `files`/`download`, `sql`, `test-copy-login`.

**Note on CLI defaults:** `cli/cloud-agents.ts` makes `secrets set --card` default to requiring owner approval (`--approve` by default; `--no-approve` opts out), matching `SECURITY.md`, while enforcing `mode: 0o600` on config/runner files, `normalizeRunnerId`, and runner origin mismatch checks.

### 2.2 Worker HTTP & WebSocket API (`src/index.ts`)

The Worker already exposes a comprehensive REST/SSE/WebSocket API (~100 routes) split across:

- **Token API (`/<path>`):** Full programmatic surface authenticated by `Authorization: Bearer <token>`:
  - Bootstrap `API_TOKEN` (timing-safe compare in `src/index.ts`) -> `{ owner: env.OWNER, role: "admin" }`.
  - Per-user `ca_<48 hex>` tokens (SHA-256 hashed in `Directory` SQLite `tokens` table, `src/directory.ts`, `src/auth.ts`) -> `{ owner, role: "admin" | "member", tokenId }`.
- **Web API (`/api/<path>`):** Browser surface authenticated by Cloudflare Access JWT (`cf-access-jwt-assertion` verified via `jose` against `ACCESS_TEAM_DOMAIN` + `ACCESS_AUD` in `src/access.ts`), restricted by `webRefusal()` (`src/web.ts:114-125`) — intentionally blocking `/tokens`, `/jobs`, `/sessions/sql`, `/egress`, `/setups`, `/terminal`, `/instructions`, and `POST`/`DELETE /runners`, and requiring same-`Origin` on mutations/WebSockets.
- **Specialized auth:** Runner `rnr_<48 hex>` tokens (scoped to `GET /runners/:id/connect` WebSocket), Portal HS256 JWTs (`src/portals.ts`, scoped per `(agent, port)` and stripping all auth headers/cookies), test-copy lent tokens (`src/model-proxy.ts`, 3 h / 2,000 requests to Anthropic only), and Slack HMAC-SHA256 signatures.
- **Tenant & RBAC boundaries (`src/auth.ts`, `src/sharing.ts`):**
  - Each user has an isolated `Control` DO (`"control"` for `env.OWNER`, `"owner:<user>"` for members) and `Sessions` DO.
  - Only `admin` may manage `/users`, `PUT /workspace`, or another user's `/tokens`.
  - Agent sharing enforces `private` / `view` (read-only status/transcript/changes/usage, stripping inbox/ask metadata) / `prompt` (adds messaging, abort, retry, file upload; keeps stop, archive, settings, schedules, watches, desktop, terminal, portals, approvals owner-only).

### 2.3 Internal MCP & Client Integrations Already in the Repo

| Component | What it actually is | Reusable for local-agent MCP? |
| --- | --- | --- |
| `src/connectors.ts` | Outbound **MCP client** (`@modelcontextprotocol/client` `^2.4.0` + `agents/mcp/client`) connecting cloud agents to external MCP servers (Linear, Notion, Gmail, Superhuman, 150+ directory services). | Not a server, but `@modelcontextprotocol/client` is already in `package.json` for wire-level conformance testing of our new MCP server. |
| `src/antigravity/bridge.mjs` (`answerMcp` L1106, `serveMcp` L1143) | Internal loopback **MCP HTTP server** (`POST http://127.0.0.1:7431/mcp`) injected into sandboxes so Google's `agy acp` can call the `Agent` DO's tools via an inverted `events.jsonl` + long-poll loop. Zero dependencies, ~45 lines of JSON-RPC 2.0 (`2025-06-18`: `initialize`, `ping`, `tools/list`, `tools/call`). | **Protocol pattern is reusable:** proves a tiny, plain-TypeScript JSON-RPC 2.0 MCP server fits the repo cleanly. The inverted event-poll loop is sandbox-specific and not reused. |
| `src/portals.ts` + `src/portal-server.ts` | Authenticated reverse proxy for previewing sandbox dev servers at `<agent>-<port>.<PORTAL_DOMAIN>`. | Not MCP; exposed as a managed resource/tool via `POST /agents/:id/portals`. |
| `clients/pi-roam/` | Native Pi Roam plugin connecting to 15 Worker REST endpoints + 3 WebSockets (`/sessions/:id/connect`, `/sessions/:id/machine`, `/agents/:id/desktop/*`). Enforces `read`/`use`/`setup` capabilities and keeps approvals human-only. | Pi-only; does not cover onboarding, credentials, secrets, connectors, projects, users/tokens, runners, jobs, `sessions_sql`, diffs, or usage/bills. |

### 2.4 Cloud Agents' Own Toolset (`src/agent.ts`) vs. Local Coding Agents

Cloud agents inside Pi Durable receive **38 built-in tools** (machine tools, 7 fleet tools, 4 watch/schedule tools, 7 owner-UI tools, 4 secret/account tools, 3 sandbox/portal tools, 7 analytics/ops tools, plus `tool_search` across external MCP connectors).

- **Cloud agents have today, local agents lack:** `agent_settings` (switch model/thinking/speed), `send_file` (upload), `agent_transcript` (paginated), `portal` management, `sandbox_report`/`sandbox_trial`, `worker_failures`, `site_visits`, `ask_owner` interactive cards.
- **Local coding agents have today (via shell/CLI), cloud agents lack:** initial Cloudflare/Wrangler/Docker onboarding, deploying `cloud-agents` itself (`scripts/deploy.sh`), managing `users`/`tokens`/`projects`/`credentials`/`secrets`/`connectors`/`instructions`/`jobs`/`runners`/`profiles`/`egress`/`setups`, deciding `approvals`, and interactive `shell`.

### 2.5 Client-by-Client Practical Status Today

| Local Client | Works via Bash + CLI today? | Native integration today? | Primary gap solved by MCP |
| --- | --- | --- | --- |
| **Claude Code** | Partial (post-deploy CLI + shell scripts) | None | Typed tools in any repo, secret-safe onboarding, 30+ missing endpoints, bounded transcripts/SQL, progress-aware waits |
| **Codex CLI / App** | Partial | None | Same; non-TTY shell breaks `login`/`secrets set` prompts |
| **Cursor / Windsurf** | Partial | None | First-class `mcp.json` discovery & approval badges |
| **Antigravity (`agy`)** | Partial | None outside cloud sandbox | Native `mcpServers` integration across local workspaces |
| **Pi** | Partial + `clients/pi-roam` | Fleet/session/desktop plugin | Onboarding, workspace admin, secrets, connectors, jobs, `sessions_sql`, diffs |
| **Claude Desktop / ChatGPT / Mobile / Web MCP** | **No** (no shell) | **None** | Remote `/mcp` unlocks full control with zero local install |

---

## 3. Recommended MCP Architecture

### 3.1 Comparison: Local Stdio vs. Remote Streamable HTTP vs. Hybrid Phased

| Dimension | (A) Local stdio (`cloud-agents mcp`) | (B) Remote Streamable HTTP (`POST /mcp` on Worker) | (C) Hybrid / Phased *(Recommended)* |
| --- | --- | --- | --- |
| **Pre-deploy onboarding** | **Full:** checks Node/Wrangler/Docker, edits non-secret `.env`, generates `API_TOKEN`/`PROFILE_KEY` into `0600` file, runs `scripts/deploy.sh`, writes CLI config, verifies live Worker. | **Impossible** before a Worker exists. | **Phase 1 (Local stdio)** immediately delivers complete onboarding + full fleet & workspace admin. |
| **Local machine & secret-manager integration** | **Full:** pairs & installs local runners (`scripts/install-mac-runner.sh`), reads `gh auth token` / Keychain / 1Password (`--value-cmd`), uploads/downloads local files. | Cannot access local machine, local files, `wrangler`, or OS keychain. | Local stdio registers local onboarding/runner/file/keychain tools; remote `/mcp` exposes only Worker-safe tools. |
| **No-bash / hosted / mobile MCP clients** | Requires local git checkout + Node `26.15.1`. | **Full:** works from Claude.ai, ChatGPT, remote coding agents, CI, and mobile MCP hosts with URL + token. | **Phase 2 (`POST /mcp`)** adds stateless HTTP MCP on the Worker reusing the exact same tool registry. |
| **Worker & Durable Object impact** | Zero Worker changes in Phase 1. | Stateless `POST /mcp` in `src/index.ts` — **no new Durable Object class** (important: `src/auth.ts:63-67` notes Cloudflare refuses rollbacks once a new DO class has objects). | Safe rollbacks preserved; zero DO migration risk. |
| **Authentication** | Reads `~/.config/cloud-agents/config.json` (or `CLOUD_AGENTS_URL` + `CLOUD_AGENTS_TOKEN`) in-process; token never enters LLM context. | Explicit `Authorization: Bearer <token>` (`ca_*` or `API_TOKEN`, optional scoped tokens; OAuth 2.1 in Phase 2b). Never accepts ambient Access cookies. | Identical `authenticate()` + tenant isolation + RBAC across both transports. |

### 3.2 Architecture Diagram

```text
Local coding agent                                  Hosted / web / mobile MCP client
(Claude Code, Codex, Cursor, Pi, Antigravity)       (Claude.ai, remote IDE, CI)
                  │                                                   │
                  │ stdio (NDJSON, JSON-RPC 2.0)                      │ HTTPS POST /mcp
                  ▼                                                   │ (Streamable HTTP,
┌──────────────────────────────────────────┐                          │  Bearer token)
│ cli/mcp.ts (`cloud-agents mcp`)          │                          ▼
│  ├─ cli/mcp-onboarding.ts (7 local tools)│       ┌─────────────────────────────────────┐
│  │   ├─ Node/Wrangler/Docker/.env checks │       │ Cloudflare Worker (`src/index.ts`)  │
│  │   ├─ 0600 secret gen + deploy.sh      │       │  ├─ authenticate() (Bearer only)    │
│  │   └─ local runner & --value-cmd       │       │  └─ src/mcp/worker.ts               │
│  └─ src/mcp/remote-tools.ts (25 tools)   │       │      └─ src/mcp/remote-tools.ts     │
│      └─ src/mcp/protocol.ts (JSON-RPC +  │       │          └─ src/mcp/protocol.ts     │
│         redaction filter)                │       │              │ (in-process call)    │
└──────────────────┬───────────────────────┘       │              ▼                      │
                   │ HTTPS + Bearer token          │        answerApi() ──► Control /    │
                   └──────────────────────────────►│                        Agent /      │
                                                   │                        Directory /  │
                                                   │                        Sessions DOs │
                                                   └─────────────────────────────────────┘
```

### 3.3 Why Local Stdio Is Non-Negotiable for Onboarding

Before any Worker exists, a new self-hoster must navigate steps documented in `README.md` and `docs/reference.md`:
1. Verify Node `26.15.1` (`.node-version`), Wrangler login (`wrangler auth token --json`), Docker + Linux `amd64` buildx (and warn on macOS Colima without `--vz-rosetta` or with `containerd-snapshotter: true`).
2. Populate `.env` while avoiding reserved `CLOUD_AGENTS_OWNER` IDs (`owner`, `admin`, `control`, `directory`, `system`, `default` in `src/auth.ts:34`) and malformed `PORTAL_DOMAIN` values (`scripts/portal-domain.ts`).
3. Generate 32-byte hex `API_TOKEN` and `PROFILE_KEY` into a `0600` file **outside the LLM's context window** (and remind/help back up `PROFILE_KEY`, since losing it loses encrypted Chrome profiles).
4. Run `scripts/deploy.sh --secrets-file <path>`, delete the temporary secrets file on success, write `~/.config/cloud-agents/config.json` (`0600`), and verify `GET /revision`, `GET /whoami`, and `GET /models`.
5. Add a first model provider (OAuth URL or local secret manager), start a smoke-test agent, and optionally pair a local `runner` daemon (`scripts/install-mac-runner.sh`) or configure Cloudflare Access / Slack / Portals.

Only a local stdio MCP server can execute steps 1–4 and runner installation safely without exposing raw secrets to the coding agent.

### 3.4 Why Remote Streamable HTTP (`/mcp`) Complements It in Phase 2

A stateless `POST /mcp` handler in `src/index.ts` (routed before `webRequest()`):
- Implements MCP Streamable HTTP (`2025-06-18`): `POST /mcp` handles single or batched JSON-RPC 2.0 requests and returns `200 application/json` (or `202` for notifications); `GET /mcp` returns `405 Method Not Allowed` (explicitly valid per spec when server-initiated SSE streams are not needed).
- Reuses `src/mcp/protocol.ts` and `src/mcp/remote-tools.ts` unchanged, calling `answerApi()` in-process with the authenticated `AuthPrincipal` — zero extra network hop, zero new DO class, full tenant isolation (`Control` / `Sessions` DOs) and `admin`/`member` RBAC automatically enforced.

### 3.5 SDK & Supply-Chain Choice (Aligned with `AGENTS.md`)

- **Currently in `node_modules/@modelcontextprotocol/`:** `@modelcontextprotocol/client` (`^2.4.0`, direct dep for `src/connectors.ts`) and `@modelcontextprotocol/core` (`2.4.0`, transitive). `@modelcontextprotocol/server` is **not** installed (`agents/mcp` only declares it as a peer dependency).
- **Repo convention (`AGENTS.md`):** *"Stay in plain TypeScript."* Input validation uses plain TS narrowing (`src/parse.ts`), not Zod, and `src/antigravity/bridge.mjs:1106-1162` already demonstrates a 55-line zero-dep MCP JSON-RPC 2.0 server.
- **Recommendation:** Build a **zero-dependency plain-TypeScript MCP protocol core (`src/mcp/protocol.ts`, ~220 LOC)** supporting MCP `2025-06-18` (`initialize`, `notifications/initialized`, `ping`, `tools/list`, `tools/call`, `resources/list`, `resources/templates/list`, `resources/read`, `prompts/list`, `prompts/get`, plus progress notifications and outbound secret redaction).
  - Runs identically on Node stdio (`cli/mcp.ts`) and Cloudflare Workers (`src/mcp/worker.ts`) with zero runtime shims.
  - Conformance-tested in Vitest/offline tests using the official `@modelcontextprotocol/client` (`StdioClientTransport` and `StreamableHTTPClientTransport`) already in `package.json`.
  - Only add `@modelcontextprotocol/server` later if Phase 2b implements full OAuth 2.1 authorization-server endpoints or stateful SSE resumability.

---

## 4. Complete MCP Tool, Resource & Prompt Catalog

### Tool-Budget & Annotation Principles

- Exposing 90+ 1:1 micro-tools bloats local coding agents' context (~15k–20k tokens of schema) and hurts tool selection.
- Collapsing reads and deletes into 2–3 mega-tools breaks MCP annotations (`readOnlyHint` becomes false for reads, disabling safe auto-approval in Claude Code, Cursor, Codex, and Antigravity).
- **Design target: 32 domain-grouped tools** (25 on remote `/mcp`, plus 7 local-only onboarding/runner tools on stdio), **strictly separating read-only tools from mutating/destructive tools** so every MCP annotation is truthful, plus **9 MCP Resources** and **6 MCP Prompts**.

Annotations legend: `RO` = `readOnlyHint`, `DES` = `destructiveHint`, `IDEM` = `idempotentHint`, `OW` = `openWorldHint`.

### 4.1 Local Onboarding, Deployment & Runner Tools (Stdio Only — 7 Tools)

| # | Tool | Purpose & Key Inputs / Outputs | `RO/DES/IDEM/OW` | Repo / Endpoint Mapping |
| --- | --- | --- | --- | --- |
| 1 | `onboarding_doctor` | Preflight & live health check: Node version vs. `.node-version`, `node_modules`, Wrangler login status (never prints token), Docker + `linux/amd64` buildx (+ macOS Colima rosetta/snapshotter check), `.env` validation (`normalizeOwnerId`, `portalDomainProblem`), `~/.config/cloud-agents/config.json`, local runners & LaunchAgent, plus optional live `GET /revision`, `GET /whoami`, `GET /models`, `GET /credentials`. Always inspects the server's configured `repoDir` (configured via `--repo` at server startup). Input: `{ includeLive?: boolean }`. | `T / F / T / T` | `.node-version`, `scripts/deploy.sh`, `scripts/check-settings.mjs`, `scripts/portal-domain.ts`, `src/auth.ts:34-43`, `GET /revision`, `GET /whoami`, `GET /models` |
| 2 | `onboarding_env` | Read, set, or unset **non-secret** `.env` keys against an explicit allowlist from `.env.example` (`CLOUDFLARE_ACCOUNT_ID`, `CLOUD_AGENTS_OWNER`, `CLOUD_AGENTS_DOMAIN`, `ACCESS_*`, `PORTAL_DOMAIN`, `FAST_STARTS`, `SERVICE_REPO`, `ANSWER_CHECK_REPOS`, `KNOWLEDGE_BASE`, `SHARED_INSTRUCTIONS_URL`, `CLOUD_AGENTS_TIME_ZONE`, `CLOUDFLARE_PLACEMENT`, `MAP_TILE_*`, `VISITS_D1_*`, `LAUNCHD_LABEL_PREFIX`). **Rejects** secret keys (`API_TOKEN`, `PROFILE_KEY`, `CLOUDFLARE_API_TOKEN`, provider keys). Validates owner ID and portal domain before writing; guards changing `CLOUDFLARE_ACCOUNT_ID` when already configured unless `confirmAccountChange: true`. Input: `{ action: "read" \| "set" \| "unset", values?, keys?, confirmAccountChange? }`. | `F / F / T / F` | `.env.example`, `cloudflare.config.ts`, `src/auth.ts:34-43`, `scripts/portal-domain.ts` |
| 3 | `onboarding_prepare_secrets` | Secret-safe generation of 32-byte hex `API_TOKEN` and/or `PROFILE_KEY` directly into `~/.config/cloud-agents/bootstrap-secrets.env` (`0600` inside `0700` dir, **outside** the git checkout so `git add` can never stage it). Optional `backupProfileKeyToKeychain` (macOS `security`). Returns **only** `{ path, apiToken: { present, sha256Prefix }, profileKey: { present, sha256Prefix }, backupNote }` — never raw bytes. Input: `{ generate?: ("API_TOKEN" \| "PROFILE_KEY")[], overwrite?: boolean, backupProfileKeyToKeychain?: boolean }`. | `F / F / F / F` | `node:crypto`, `README.md`, `docs/reference.md` |
| 4 | `onboarding_deploy` | Runs `scripts/deploy.sh` (automatically passing `--secrets-file` when prepared secrets exist), scrubs output for secrets, writes `~/.config/cloud-agents/config.json` (`0600`) with deployed `WORKER_ORIGIN` + generated `API_TOKEN`, unlinks the temporary bootstrap secrets file on success, and verifies `GET /revision` + `GET /whoami`. Also supports `mode: "dry_run"` (`check-settings.mjs` + prepare) and `mode: "verify"`. Input: `{ mode?: "deploy" \| "dry_run" \| "verify", allowOutdated?: boolean, configureCli?: boolean }`. | `F / F / T / T` | `scripts/deploy.sh`, `scripts/check-settings.mjs`, `cli/cloud-agents.ts`, `GET /revision`, `GET /whoami` |
| 5 | `onboarding_configure_cli` | Writes `~/.config/cloud-agents/config.json` (`0600`) without accepting a raw token from the LLM. Supports `target: "offline"` (`http://localhost:8788`, token `"offline"`), `fromSecretsFile` (reads `API_TOKEN` from bootstrap file), or `tokenCmd` (e.g. `op read ...` / `security find-generic-password ...`). Input: `{ target?: "offline" \| "worker", url?, fromSecretsFile?, tokenCmd? }`. | `F / F / T / F` | `cli/cloud-agents.ts` (`config`) |
| 6 | `onboarding_setup_guide` | Produces exact, deployment-specific setup steps, DNS records, and deep links for Cloudflare Access (`ACCESS_*`), Portals (`AAAA * 100::` + ACM), Slack (pre-filled `slack-app-manifest.yaml` with the user's `workers.dev` URL), GitHub/Cloudflare webhooks, Workers Builds `release` branch, and E2B templates. Input: `{ topic: "access" \| "slack" \| "portals" \| "webhooks" \| "workers_builds" \| "e2b" \| "all" }`. | `T / F / T / F` | `docs/reference.md`, `slack-app-manifest.yaml` |
| 7 | `local_runner_manage` | Pair and operate local machine runners without exposing `rnr_*` tokens: `register` calls `POST /runners` and writes `~/.config/cloud-agents/runners/<id>.json` (`0600`, redacting token from output); `install_service` runs `scripts/install-mac-runner.sh` (or outputs a systemd unit on Linux); `status` checks local file, LaunchAgent/process, and `GET /runners`; `revoke` calls `DELETE /runners/:id` and removes the local file. Input: `{ action: "status" \| "register" \| "install_service" \| "revoke", id?, name?, cwd?, shareNetwork? }`. | `F / T / F / T` | `GET/POST /runners`, `DELETE /runners/:id`, `cli/cloud-agents.ts`, `scripts/install-mac-runner.sh` |

### 4.2 Fleet & Agent Operations (Stdio + Remote `/mcp` — 12 Tools)

| # | Tool | Purpose & Key Inputs / Outputs | `RO/DES/IDEM/OW` | Worker Endpoint(s) |
| --- | --- | --- | --- | --- |
| 8 | `agents_list` | List fleet tree with optional filters (`includeArchived`, `includeShared`, `project`, `status`, `needsYou`) or full-text search across names/tasks/transcripts. Input: `{ includeArchived?, includeShared?, project?, status?, query?, limit? }`. | `T / F / T / F` | `GET /agents?all=&shared=`, `GET /search?q=&tasks=include` |
| 9 | `agent_inspect` | Read-only inspection of one agent. Input: `{ agentId, include?: ("status" \| "transcript" \| "changes" \| "usage" \| "watches" \| "schedules" \| "egress" \| "entries" \| "since_asked" \| "sandbox_files")[], transcriptTail?: number, throughEntry?: number, egressLimit?: number, wakeSandbox?: boolean }`. Defaults to non-waking reads; `sandbox_files` requires `wakeSandbox: true` (since `GET /agents/:id/files` wakes sandboxes). Returns bounded, provenance-labelled data. | `T / F / T / F` | `GET /agents/:id`, `/transcript`, `/changes`, `/usage`, `/watches`, `/schedules`, `/egress`, `/snapshot`, `/entries`, `/since-asked`, `/files` |
| 10 | `agent_start` | Start a new cloud or runner agent. Input: `{ task?, name?, model?, speed?, thinking?, project?, repo?, target?, sandboxProvider?, cwd?, allowedDomains?, noInternet?, network?, profile?, files?, sharing?, requestId?, wait?, waitTimeoutMs? }`. Resolves `project` by name/ID and validates `model` against `GET /models`. Returns `{ id, name, model, operationId, reply? }`. | `F / F / F / T` | `POST /agents`, `GET /projects`, `GET /models`, optional `GET /agents/:id/wait/:opId` |
| 11 | `agent_send` | Send a message (`steer` or `queue`), submit structured `answers` to open `ask_owner` questions, skip asks, retry last failure, or compact context. Uses idempotent `id: "mcp:<requestId>"`. Input: `{ agentId, action?: "message" \| "answer" \| "skip_asks" \| "retry" \| "compact", text?, steer?: boolean, answers?, skipIds?, files?, requestId?, wait?, waitTimeoutMs? }`. | `F / F / F / T` | `POST /agents/:id/messages`, `/skip`, `/retry`, `/compact` |
| 12 | `agent_wait` | Bounded long-poll for an operation (`waitTimeoutMs`, default `60_000`, max `300_000`), emitting MCP progress notifications every 25 s and returning early with structured `state: "waiting_approval" \| "waiting_question"` when owner input is needed. Input: `{ agentId, operationId, timeoutMs? }`. | `T / F / T / F` | `GET /agents/:id/wait/:opId?timeout=25000`, `GET /agents/:id` |
| 13 | `agent_lifecycle` | Control execution & sandbox durability: `abort`, `stop` (`tree?: boolean`), `archive` (`stops?: boolean`, `ends?`), `restore`, `checkpoint_sandbox`, `stop_sandbox`, `use_previous_backup`. Input: `{ agentId, action, tree?, stops?, ends? }`. | `F / T / F / F` | `POST /agents/:id/{abort,stop,archive,restore,checkpoint-sandbox,stop-sandbox,use-previous-backup}` |
| 14 | `agent_configure` | Update agent settings & triage state: `name`, `model`/`thinking`/`speed`, `project` (`name \| id \| null`), `sharing` (`private \| view \| prompt`), `profile` (`name \| null`), `network` (`on \| off \| runnerId`), `pinned`, `seenThrough`, `later`. Input: `{ agentId, ...fields }`. | `F / F / T / F` | `POST /agents/:id/{name,settings,project,sharing,pin,seen,later}`, `PUT /agents/:id/{profile,network}` |
| 15 | `agent_automations` | Manage an agent's schedules (`stop \| run \| pause \| resume`), GitHub/Worker/runner watches (`stop`), and portals (`open \| close`). Input: `{ agentId, kind: "schedule" \| "watch" \| "portal", action, target }`. | `F / F / F / T` | `POST /agents/:id/{schedules,watches,portals}` |
| 16 | `files_read` | Strictly read-only: list stored R2 files (`GET /files?agentId=`) or fetch one file (`GET /files/:id`) or embedded entry image (`GET /agents/:id/entries/:entryId/images/:index`). Returns bounded UTF-8 text or MCP `image` content blocks for small files without writing to local disk. Input: `{ action: "list" \| "get" \| "entry_image", agentId?, fileId?, entryId?, imageIndex?, maxBytes? }`. | `T / F / T / F` | `GET /files`, `GET /files/:id`, `GET /agents/:id/entries/:entryId/images/:index` |
| 16b | `files_download` | Local stdio only: downloads a stored R2 file (`GET /files/:id`) to a confined local destination path (`outPath`, restricted to the configured working directory / download root with symlink and path-traversal checks). Input: `{ fileId, outPath }`. | `F / F / T / F` | `GET /files/:id` |
| 17 | `files_write` | Upload a file to R2 (`POST /files` or multipart `/files/parts` for >5 MiB, from `localPath` on stdio or inline `content`/`base64`) optionally attached to `agentId`, or delete a file (`DELETE /files/:id`). Input: `{ action: "upload" \| "delete", name?, localPath?, content?, contentType?, agentId?, fileId? }`. | `F / T / F / F` | `POST /files`, `POST /files/parts`, `PUT /files/:id/parts/:n`, `POST /files/:id/whole`, `DELETE /files/:id` |
| 18 | `sessions_sql` | Read-only SQLite SQL across all transcripts, tool calls, turns, feedback, sandbox events, and app events; returns structured JSON rows (empty `query` returns `SESSIONS_SCHEMA`). Input: `{ query?: string }`. | `T / F / T / F` | `POST /sessions/sql` |
| 19 | `say_route` | Route a multi-topic note through the Worker's "Choose for me" sorter (`POST /said`) or move a routed part (`POST /said/:key/:at`). Input: `{ action: "send" \| "move", key, text?, files?, model?, thinking?, speed?, at?, to?, from? }`. | `F / F / F / T` | `POST /said`, `POST /said/:key/:at` |

### 4.3 Workspace Administration (Stdio + Remote `/mcp` — 13 Tools)

| # | Tool | Purpose & Key Inputs / Outputs | `RO/DES/IDEM/OW` | Worker Endpoint(s) |
| --- | --- | --- | --- | --- |
| 20 | `workspace_overview` | Consolidated read-only snapshot of the workspace. Input: `{ sections?: ("whoami" \| "workspace" \| "projects" \| "models" \| "limits" \| "sandbox_provider" \| "profiles" \| "runners" \| "setups" \| "instructions" \| "details" \| "repositories" \| "revision")[] }`. | `T / F / T / F` | `GET /whoami`, `/workspace`, `/projects`, `/models`, `/limits`, `/sandbox-provider`, `/profiles`, `/runners`, `/setups`, `/instructions`, `/details`, `/repositories`, `/revision` |
| 21 | `usage_and_bills` | Read spend, subscription limits, monthly bills, egress audit logs, and sandbox trial reports. Input: `{ report: "usage" \| "bills" \| "limits" \| "egress" \| "sandbox_trial", days?, month?, kept?, agentId?, limit?, from?, to? }`. | `T / F / T / F` | `GET /usage-report`, `/bills`, `/limits`, `/egress`, `/sandbox-provider/trial/report` |
| 22 | `projects_manage` | Create/update/delete projects and clear cached repository setup snapshots. Input: `{ action: "create" \| "update" \| "delete" \| "forget_setup", name?, id?, newName?, repo?, sharing? }`. | `F / T / F / F` | `POST /projects`, `PUT/DELETE /projects/:id`, `DELETE /setups/:owner/:repo` |
| 23 | `credentials_and_secrets_status` | Read-only inventory of configured credentials (names, types, expiry — never values), active provider login flows, and user secrets metadata (`repo` scopes + delivery mode — never values). Input: `{ repo?: string }`. | `T / F / T / F` | `GET /credentials`, `GET /logins`, `GET /secrets` |
| 24 | `credentials_and_secrets_manage` | **Secret-safe** credential & secret management — **accepts no raw secret strings as LLM arguments**. Supports: (1) OAuth/device-code logins (`start_login`, `poll_login`, `cancel_login` -> returns auth URL/code); (2) local-only out-of-band upload (`upload_github_from_gh`, `upload_from_auth_json`, `upload_via_cmd` pulling from Keychain/1Password CLI for provider keys, Slack tokens, or `--host`/`--env`/`--typed`/`--card` secrets); (3) `handoff_url` returning the exact Worker Settings URL or hidden-prompt CLI command; (4) `delete_credential`, `delete_secret`, `remove_custom_provider`, and non-secret metadata edits (hosts/header/approve flag). | `F / T / F / T` | `POST/GET/DELETE /logins`, `PUT/DELETE /credentials/:p`, `DELETE /providers/:id`, `PUT/DELETE /secrets/:name` |
| 25 | `connectors_read` | List connectors & status, search the ~155-service directory, inspect offered tools (with approval badges), and list accounts on multi-account connectors. Input: `{ action: "list" \| "directory" \| "tools" \| "accounts", query?, connectorId? }`. | `T / F / T / F` | `GET /connectors`, `/connectors/directory`, `/connectors/tools`, `/connectors/:id/accounts` |
| 26 | `connectors_manage` | Add directory or custom MCP connector, change access mode (`read \| write \| open`), initiate OAuth (`connect` -> returns `authUrl` or `needsApp` guide; local stdio also accepts `keyCmd`/`appSecretCmd`), add account, connect/disconnect Gmail dedicated sender, or disconnect/remove. Input: `{ action: "add" \| "set_access" \| "connect" \| "add_account" \| "connect_sender" \| "disconnect_sender" \| "disconnect", id, service?, account?, url?, auth?, access?, description?, keyCmd?, appId?, appSecretCmd? }`. | `F / T / F / T` | `PUT/POST/DELETE /connectors/:id`, `POST /connectors/:id/accounts`, `POST/DELETE /connectors/:id/sender` |
| 27 | `approvals_list` | List pending (or recent resolved) approval cards with `askView` human-readable summaries (email recipients/subject/body preview, card/form details, runner command, exact `key/agentId/taskId`). Input: `{ includeResolved?: boolean }`. | `T / F / T / F` | `GET /approvals`, `GET /approvals?all=1` |
| 28 | `approvals_decide` | Approve or refuse a pending call. Requires full `(key, agentId, taskId)` tuple (`src/approvals.ts`), optional `reason`, and optional email `edit`. See Section 5 for gating & prompt-injection considerations. Input: `{ key, agentId, taskId, allow: boolean, reason?, edit? }`. | `F / T / F / T` | `POST /approvals/:key` |
| 29 | `jobs_read` | Read scheduled jobs, single job details/recent runs, bounded job run logs, and job watches. Input: `{ action: "list" \| "show" \| "log" \| "watches", name?, runId?, maxBytes? }`. | `T / F / T / F` | `GET /jobs`, `/jobs/:name`, `/jobs/:name/log`, `/job-watches` |
| 30 | `jobs_manage` | Upsert job spec, trigger run, stop running job, delete job, watch/unwatch job. Input: `{ action: "upsert" \| "run" \| "stop" \| "delete" \| "watch" \| "unwatch", name, spec? }`. | `F / T / F / T` | `PUT/DELETE /jobs/:name`, `POST /jobs/:name/{run,stop}`, `PUT/DELETE /job-watches/:name` |
| 31 | `workspace_settings_manage` | Update standing personal instructions (`PUT /instructions`), owner form details (`PUT /details`), default sandbox provider & trial (`PUT /sandbox-provider`, `/trial`), Chrome profiles (`POST/DELETE /profiles`), workspace default sharing (`PUT /workspace`), cost alerts/projects/plan prices (`PUT /cost-settings`, `/cost-projects`, `/plan-prices/:id`), and app telemetry toggle (`PUT /app-events`). | `F / T / T / F` | `PUT /instructions`, `/details`, `/sandbox-provider`, `/sandbox-provider/trial`, `/workspace`, `/cost-settings`, `/cost-projects`, `/plan-prices/:id`, `/app-events`, `POST/DELETE /profiles` |
| 32 | `users_and_tokens_manage` | Admin user management (`list_users`, `upsert_user`, `disable_user`), runner revocation (`revoke_runner`), and API token lifecycle (`list_tokens`, `revoke_token`, and secret-safe `create_token` which on stdio writes to a `0600` file or returns the CLI command instead of printing raw `ca_*` into LLM context). | `F / T / F / F` | `GET/POST /users`, `DELETE /users/:owner`, `GET/POST /tokens`, `DELETE /tokens/:id`, `DELETE /runners/:id` |

### 4.4 MCP Resources (9)

| URI / Template | Scope | Purpose |
| --- | --- | --- |
| `cloud-agents://status` | Local + Remote | Deployment health, `whoami`, Worker URL, revisions, and (local) `.env`/Wrangler/Docker readiness. |
| `cloud-agents://fleet` | Local + Remote | Compact formatted fleet tree (active agents, `needsYou`, status, spend). |
| `cloud-agents://approvals/pending` | Local + Remote | Pending approval cards rendered with human-readable summaries. |
| `cloud-agents://agent/{id}/status` | Local + Remote | Live status, sandbox state, pending asks/approvals, and usage for one agent. |
| `cloud-agents://agent/{id}/diff` | Local + Remote | Workspace diff (`GET /agents/:id/changes`) without waking the sandbox. |
| `cloud-agents://agent/{id}/transcript` | Local + Remote | Bounded recent transcript entries with untrusted-data framing. |
| `cloud-agents://schema/sessions-sql` | Local + Remote | `SESSIONS_SCHEMA` DDL for writing accurate `sessions_sql` queries. |
| `cloud-agents://config/env-template` | Local only | `.env.example` keys, descriptions, and current non-secret values/presence. |
| `cloud-agents://docs/security` | Local + Remote | Trust boundaries & non-boundaries distilled from `SECURITY.md`. |

### 4.5 MCP Prompts (6)

| Prompt | Arguments | Workflow |
| --- | --- | --- |
| `onboard-cloud-agents` | `mode?: "offline" \| "deploy"` | Guided end-to-end onboarding: `onboarding_doctor` -> `.env` -> `onboarding_prepare_secrets` -> `onboarding_deploy` -> OAuth/secret-safe model login -> smoke-test agent. |
| `setup-browser-access` | `domain` | Custom domain + Cloudflare Access app setup, setting `CLOUD_AGENTS_DOMAIN`/`ACCESS_*`, and safe redeploy. |
| `setup-slack-and-portals` | `portalDomain?` | Pre-filled `slack-app-manifest.yaml`, secret-safe Slack credentials, `--slack` user mapping, and isolated `PORTAL_DOMAIN` (`AAAA * 100::`). |
| `pair-local-runner` | `runnerId`, `cwd?`, `shareNetwork?` | Secret-safe runner registration, LaunchAgent/systemd install, online verification, and test run on `runner:<id>`. |
| `triage-fleet` | — | Reads `fleet`, `approvals/pending`, and `jobs_read(watches)` and summarizes everything waiting on the owner. |
| `audit-security-and-costs` | `days?` | Reviews `usage_and_bills`, stored credentials/secrets scopes, connector access modes, shared `prompt` agents, and active tokens. |

### 4.6 New or Enhanced Worker Endpoints Needed

Phase 1 (local stdio) requires **zero Worker changes**. For Phase 2 (and quality-of-life improvements):

1. **`POST /mcp` (and `GET /mcp` -> `405`)** *(Phase 2, required)*: Stateless Streamable HTTP MCP entrypoint in `src/index.ts` (before `webRequest()`), Bearer auth only, calling `src/mcp/worker.ts` -> `answerApi()`.
2. **`GET /health` or enrich `GET /whoami`** *(Phase 1b/2, optional)*: Return non-secret deployment capabilities (`workerOrigin`, `domain`, `portalDomain`, `hasAccess`, `hasProfileKey`, `hasSlack`, `revision`) so `onboarding_doctor` and remote clients can inspect deployment state without local `.env`.
3. **Optional `scopes` on `Directory` tokens (`src/directory.ts`, `src/auth.ts`)** *(Phase 2, recommended)*: Nullable `scopes TEXT` column on `tokens` (default `NULL` = full access for full backwards compatibility; e.g. `["read"]`, `["agents"]`, `["admin"]`, `["approvals"]`) so users can mint least-privilege tokens for remote MCP clients.
4. **Optional `?tail=N` on `GET /agents/:id/transcript`** *(nice-to-have)*: Avoids fetching multi-megabyte transcripts when inspecting long sessions (until then, `agent_inspect` can read `GET /agents/:id/snapshot` + `GET /agents/:id/entries?through=`).

---

## 5. Secret Hygiene & Security Model (Aligned with `SECURITY.md`)

### 5.1 Core Invariant: Zero Raw Secrets in LLM Context or Transcripts

Local coding agents persist tool inputs and outputs to disk (`~/.claude/projects/*.jsonl`, Codex logs, Cursor sync, Pi logs) and send them to upstream LLM providers. Therefore:
- **No MCP tool accepts a raw secret string** (`API_TOKEN`, `PROFILE_KEY`, provider API keys, GitHub PATs, Slack tokens, payment cards, `--host`/`--env`/`--typed` values) as a parameter.
- **No MCP tool returns a raw secret string** in its result or error message.

### 5.2 Secret-Safe Patterns by Operation

| Secret Operation | How the MCP Server Keeps It Out of the LLM |
| --- | --- |
| **Bootstrap `API_TOKEN` & `PROFILE_KEY`** | `onboarding_prepare_secrets` generates 32-byte hex values in-process via `node:crypto` and writes `~/.config/cloud-agents/bootstrap-secrets.env` (`0600`, inside `0700` dir, **outside** the git repo — also note `.secrets.local` should be added to `.gitignore`). Returns only `{ present, sha256Prefix }`. `onboarding_deploy` passes `--secrets-file`, writes `~/.config/cloud-agents/config.json` (`0600`), and deletes the temp file. Optional macOS Keychain backup for `PROFILE_KEY`. |
| **Model subscriptions & MCP connectors (OAuth)** | `credentials_and_secrets_manage` / `connectors_manage` call `POST /logins` or `POST /connectors/:id`, returning the browser sign-in URL / device code for the user to complete directly in their browser (`Browser -> Provider -> Worker -> Control DO`). |
| **API keys, Slack tokens, `--host`/`--env`/`--typed`/`--card` secrets** | **Local stdio:** runs local out-of-band sources (`gh auth token`, `~/.config/cloud-agents/auth.json`, or `--value-cmd` such as `op read ...` / `security find-generic-password ...`, reusing `cli/secrets.ts`) and uploads directly over HTTPS without echoing stdout. **Without a secret manager or on remote `/mcp`:** returns the exact Worker Settings URL (`https://<domain>/settings/models`, `/settings/secrets`, `/settings/connections`) or copy-paste hidden-TTY CLI command (`cloud-agents creds key ...` / `cloud-agents secrets set ...`). |
| **Runner `rnr_*` & user `ca_*` tokens** | `local_runner_manage(register)` saves `rnr_*` directly to `~/.config/cloud-agents/runners/<id>.json` (`0600`) and redacts it from output. `users_and_tokens_manage(create_token)` on stdio writes `ca_*` to a `0600` file (or instructs the user to run `cloud-agents tokens create` in their terminal). |
| **Defense-in-depth output scrubber** | `src/mcp/protocol.ts` filters every tool result and error (including subprocess output from `scripts/deploy.sh`) and replaces the active config token, env tokens, and known token patterns (`ca_[0-9a-f]{48}`, `rnr_[0-9a-f]{48}`, `xoxb-...`, `sk-ant-...`, `ghp_...`, `github_pat_...`, `Bearer \S{20,}`) with `[REDACTED]`. |

### 5.3 Prompt Injection, Approvals & Auth Boundaries

Aligned with `SECURITY.md` (*"Prompt injection & untrusted code in a sandbox"*, *"Repository `.agents/setup` hooks"*, *"workers.dev bootstrap token"*, *"ACCESS_EMAILS"*):

1. **Indirect prompt injection from cloud-agent output into local coding agents:**
   - When a local coding agent calls `agent_inspect(transcript|changes)`, `files_read`, or `sessions_sql`, it reads untrusted text produced by cloud agents that may have browsed hostile pages or untrusted PRs.
   - If the local coding agent is running in an auto-approve / YOLO mode, a prompt injection inside a cloud agent's transcript could try to invoke `approvals_decide`, `agent_start` (on a trusted repo with secrets), `onboarding_env` (editing `ACCESS_EMAILS`), or `users_and_tokens_manage`.
   - **Mitigations:**
     - Wrap transcript/diff/file/SQL content in explicit untrusted-data framing (`source: "cloud-agent-output"`).
     - Set truthful `readOnlyHint: false` + `destructiveHint: true` on all high-impact tools so compliant MCP hosts prompt the user.
     - Require the full `(key, agentId, taskId)` tuple on `approvals_decide` (matching `src/approvals.ts`, preventing ambiguous prefix or duplicate-call races).
     - Support `--read-only` and `--no-approvals` flags on `cloud-agents mcp` (and `cloud-agents mcp install`) to remove `approvals_decide`, approval-loosening settings, and `*Cmd` local shell execution from the MCP server (note: if the local coding agent already has its own shell access to `~/.config/cloud-agents/config.json`, this is an MCP-surface guardrail rather than an OS sandbox).
2. **Token hygiene & Access cookie exclusion:**
   - Recommend minting a labelled per-client token (`cloud-agents tokens create --label mcp-laptop`) rather than sharing root `API_TOKEN` across machines, so `lastUsedAt` is auditable and individual clients can be revoked.
   - **Remote `/mcp` must accept only explicit `Authorization: Bearer <token>` (or OAuth 2.1 in Phase 2b) — never ambient Cloudflare Access cookies**, and must validate `Origin` on browser-originated requests per the MCP Streamable HTTP specification. This preserves `webRefusal`'s boundary between browser sessions and `/tokens`/`/jobs`/`/sessions/sql`/`/runners`.
   - Member (`role: "member"`) `ca_*` tokens automatically inherit tenant isolation (`Control` DO per owner), `admin`-only `403`s, and `src/sharing.ts` (`view` vs. `prompt`) restrictions.

---

## 6. Client Configuration Snippets & Ready-to-Drop README Section

> Prerequisites: clone `cloud-agents` and run `npm ci --ignore-scripts` (Node `26.15.1`). Replace `/path/to/cloud-agents` with your clone path (or run `npm link` to expose `cloud-agents` on your `PATH`).

### 6.1 Client Configuration Snippets

#### Claude Code
```sh
claude mcp add --transport stdio cloud-agents -- node /path/to/cloud-agents/cli/cloud-agents.ts mcp
```
Or in `.mcp.json` / `~/.claude.json`:
```json
{
  "mcpServers": {
    "cloud-agents": {
      "command": "node",
      "args": ["/path/to/cloud-agents/cli/cloud-agents.ts", "mcp"]
    }
  }
}
```

#### Codex CLI (`~/.codex/config.toml`)
```toml
[mcp_servers.cloud-agents]
command = "node"
args = ["/path/to/cloud-agents/cli/cloud-agents.ts", "mcp"]
```

#### Cursor (`.cursor/mcp.json` or `~/.cursor/mcp.json`)
```json
{
  "mcpServers": {
    "cloud-agents": {
      "command": "node",
      "args": ["/path/to/cloud-agents/cli/cloud-agents.ts", "mcp"]
    }
  }
}
```

#### Pi (`~/.pi/agent/mcp.json`)
```json
{
  "mcpServers": {
    "cloud-agents": {
      "command": "node",
      "args": ["/path/to/cloud-agents/cli/cloud-agents.ts", "mcp"]
    }
  }
}
```
*(Complements `clients/pi-roam` with onboarding, workspace admin, secrets, connectors, jobs, and `sessions_sql`.)*

#### Antigravity (`~/.gemini/antigravity/mcp_config.json`)
```json
{
  "mcpServers": {
    "cloud-agents": {
      "command": "node",
      "args": ["/path/to/cloud-agents/cli/cloud-agents.ts", "mcp"]
    }
  }
}
```

#### Windsurf / Generic MCP (Local Stdio + Phase 2 Remote Streamable HTTP)
```json
{
  "mcpServers": {
    "cloud-agents": {
      "command": "node",
      "args": ["/path/to/cloud-agents/cli/cloud-agents.ts", "mcp"]
    },
    "cloud-agents-remote": {
      "type": "http",
      "url": "https://cloud-agents.<your-subdomain>.workers.dev/mcp",
      "headers": {
        "Authorization": "Bearer ${CLOUD_AGENTS_TOKEN}"
      }
    }
  }
}
```

### 6.2 Short README Section

```markdown
## Use with your local coding agent (MCP)

`cloud-agents` includes a built-in MCP server so your local coding agent (Claude Code, Codex, Cursor, Pi, or Antigravity) can onboard your deployment, manage settings and runners, start and steer cloud agents, inspect diffs and transcripts, query `sessions_sql`, and review approvals.

Add it once from your checkout:

```sh
# Claude Code
claude mcp add --transport stdio cloud-agents -- node /path/to/cloud-agents/cli/cloud-agents.ts mcp
```

For Codex, Cursor, Pi, Antigravity, or remote `/mcp` clients, see `docs/mcp-design.md` (Section 6.1).

Then ask your coding agent to set things up — for example: *"Onboard and deploy cloud-agents for my Cloudflare account, connect a model provider, and run a smoke-test agent."*

**Secret hygiene:** MCP tools do not accept raw secrets as arguments or return them to the model. Bootstrap secrets (`API_TOKEN`, `PROFILE_KEY`) are generated directly into a `0600` file outside the repo, CLI and runner credentials are written locally on disk, and model/connector sign-ins open in your browser or read from your local secret manager (`--value-cmd`).
```

---

## 7. Phased Implementation Plan

### Phase 0 — Docs & Hygiene First *(Current Step)*
- Review and finalize this design (`docs/mcp-design.md`) and drop the short MCP section into `README.md`.
- Add `.secrets.local` to `.gitignore` and add a short MCP secret-hygiene/prompt-injection paragraph to `SECURITY.md`.

### Phase 1 — Local Stdio MCP (`cloud-agents mcp`) *(~1–2 focused sessions, zero Worker deploy needed)*
- **Files to add / edit:**
  - `cli/api.ts` *(new)* — Extract shared config/HTTP/wait/project helpers from `cli/cloud-agents.ts` so CLI and MCP share one client with zero drift.
  - `src/mcp/protocol.ts` *(new, ~220 LOC)* — Zero-dep plain-TS MCP `2025-06-18` JSON-RPC 2.0 core (tools, resources, prompts, annotations, progress notifications, outbound secret scrubber).
  - `src/mcp/remote-tools.ts` *(new)* — The 25 Worker-backed tools + 8 resources + 6 prompts written against a minimal `ApiClient` interface.
  - `cli/mcp-onboarding.ts` *(new)* — The 7 local onboarding/deploy/runner tools + `env-template` resource reusing `normalizeOwnerId`, `portalDomainProblem`, `scripts/deploy.sh`, `scripts/check-settings.mjs`, `scripts/install-mac-runner.sh`, and `cli/secrets.ts`.
  - `cli/mcp.ts` *(new)* — Stdio NDJSON transport (diagnostics strictly to `stderr`; flags `--read-only`, `--no-approvals`, `--repo <dir>`).
  - `cli/cloud-agents.ts` *(edit)* — Wire `cloud-agents mcp` subcommand and delegate HTTP helpers to `cli/api.ts`.
  - `.gitignore` *(edit)* — Ignore `.secrets.local`.
- **Tests to add:**
  - `test/mcp-protocol.test.ts` — JSON-RPC framing, error handling, annotations, and outbound secret redaction (including error/subprocess paths).
  - `test/mcp-onboarding.test.ts` — `.env` allowlist & secret-key rejection, `0600` bootstrap secret generation with zero raw bytes returned, owner/portal validation.
  - `test/mcp-stdio.test.ts` (wired into `npm run test:offline`) — Spawns `node cli/cloud-agents.ts mcp` against the offline Worker using `@modelcontextprotocol/client` (`Client` + `StdioClientTransport`) to verify real end-to-end tool/resource/prompt execution.
- **Checks:** `npm run check`, `npm test`, `npm run test:offline`.

### Phase 2 — Remote Streamable HTTP MCP (`/mcp`) + Scoped Tokens *(~1 focused session)*
- **Files to add / edit:**
  - `src/mcp/worker.ts` *(new)* — Wraps `src/mcp/protocol.ts` + `src/mcp/remote-tools.ts` with an in-process `ApiClient` calling `answerApi()` for the authenticated `AuthPrincipal`.
  - `src/index.ts` *(edit)* — Mount stateless `POST /mcp` (and `GET /mcp` -> `405`) before `webRequest()`, Bearer auth only + `Origin` check; enrich `GET /whoami` (or add `GET /health`) with non-secret deployment capabilities.
  - `src/directory.ts`, `src/auth.ts` *(edit, optional)* — Add nullable `scopes TEXT` column on `tokens` (default `NULL` = full access) and enforce scopes in `src/mcp/worker.ts` / `answerApi()`.
- **Tests to add:**
  - `test/mcp-http.test.ts` (wired into `npm run test:offline`) — Uses `@modelcontextprotocol/client` (`StreamableHTTPClientTransport`) against `POST /mcp`, verifying auth, member RBAC, Access-cookie rejection, and secret redaction.
  - Full `npm run test:e2e` before releasing (Worker change).

### Phase 2b *(Optional, Later)* — OAuth 2.1 for Web/Mobile MCP Clients
- Add `/.well-known/oauth-protected-resource` + OAuth authorization flow so Claude.ai / ChatGPT mobile users can connect `https://<domain>/mcp` via browser sign-in instead of pasting a Bearer token.

---

## 8. Key Open Decisions for Thomas

1. **Launch scope — Phase 1 (local stdio) first, or Phase 1 + Phase 2 (`POST /mcp`) together?**
   - *Recommendation:* Ship **Phase 1 (`cloud-agents mcp`)** first to unblock agent-driven onboarding and full local control with zero Worker changes, then ship **Phase 2 (`POST /mcp`)** right behind it on the shared `src/mcp/remote-tools.ts` registry.
2. **Should `approvals_decide` be enabled by default on MCP, or opt-in (`--allow-approvals` / `approvals` token scope)?**
   - *Tradeoff:* Enabled by default (with `destructiveHint: true` so the local client asks the user to confirm) gives the local agent full power ("manipulate anything the user wishes") without inventing a restriction. Opt-in adds defense-in-depth if users run their local coding agent in `--dangerously-skip-permissions` / YOLO mode while reading untrusted cloud-agent transcripts.
3. **Include optional `scopes` on `Directory` tokens in Phase 2?**
   - *Recommendation:* Yes — ~40 LOC, fully backwards-compatible (`NULL` = full access), lets users mint `read` or `agents`-only tokens for remote MCP clients without risking full admin access.
4. **Protocol layer — zero-dep plain-TS core vs. adding `@modelcontextprotocol/server`?**
   - *Recommendation:* Zero-dep plain-TS (~220 LOC, matching `src/antigravity/bridge.mjs` and `AGENTS.md`), conformance-tested against the official `@modelcontextprotocol/client` already in `package.json`.
5. **CLI/MCP invocation in public docs — checkout path vs. `npm link` / npm package?**
   - *Recommendation:* Document `node /path/to/cloud-agents/cli/cloud-agents.ts mcp` (consistent with `README.md` and `"private": true`), with an optional `npm link` note for users who want `cloud-agents mcp` on `PATH`.
