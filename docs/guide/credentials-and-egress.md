# Credentials, Secrets & Egress Isolation

> **Snapshot notice:** Describes `cloud-agents` as of commit `9948ccd2`.

The core security invariant of `cloud-agents` is simple: **keep raw platform credentials out of `Agent` Durable Objects and out of sandboxes whenever possible.**

Credentials live in each owner's `Control` Durable Object. Every outbound HTTP/HTTPS request from a sandbox — and every MCP request from an agent — passes through the stateless `Egress` `WorkerEntrypoint`, which enforces domain policy, injects credentials on the upstream hop, disables automatic redirects (`redirect: "manual"`), and logs the request metadata (with query strings stripped).

## How credentials move

```mermaid
flowchart LR
  subgraph Sandbox["Sandbox Machine (Untrusted Code)"]
    CLI["Shell / git / gh / curl"]
    Chrome["Sandbox Chrome<br/>(sec-fetch-site / origin set)"]
    Agy["Antigravity CLI (agy)<br/>(optional Google plan)"]
  end

  subgraph Edge["Stateless Egress (WorkerEntrypoint)"]
    Policy["Domain Allowlist<br/>+ Browser Header Check<br/>+ Deploy & Builds Guards"]
    EnvHost["environment.cloud-agents.internal<br/>--env, /typed/ticket, /kept/ticket,<br/>/antigravity/sign-in & memory"]
    Tunnel["Raw TLS Tunnel<br/>(leavesUntouched hosts)"]
  end

  subgraph Vault["Per-Owner Control DO"]
    Creds["Model Keys, GitHub, OAuth,<br/>--host / --env / --card / --typed,<br/>One-Time Tickets"]
  end

  subgraph Upstreams["External Services"]
    GH["GitHub & APIs<br/>(Auth Injected)"]
    CFAPI["Cloudflare API<br/>(Deploy Guarded)"]
    Google["Antigravity Hosts<br/>(CLI's own TLS)"]
  end

  CLI -->|"HTTPS + placeholders"| Policy
  Chrome -->|"HTTPS (never gets<br/>platform creds)"| Policy
  CLI -->|"fetch /run secrets"| EnvHost
  Chrome <-->|"type_secret / keep_secret<br/>via one-time ticket"| EnvHost
  Agy -->|"HTTPS_PROXY CONNECT"| Tunnel

  Policy <--> Creds
  EnvHost <--> Creds
  Policy -->|"Bearer / Basic / Headers"| GH
  Policy -->|"Validated deploy calls"| CFAPI
  Tunnel -->|"raw TCP/TLS bytes"| Google
```

<p align="center">
  <img src="../media/mobile-secrets.png" alt="Settings → Secrets in dark mode" width="240" />
  <img src="../media/mobile-secret-ask.png" alt="Agent requesting a host-scoped secret in chat" width="240" />
</p>

### Browser requests never get platform credentials

Web pages opened in sandbox Chrome cannot steal injected API keys. `Egress` checks for browser-controlled headers (`sec-fetch-site` and `origin`, `src/egress-policy.ts`) and refuses to attach GitHub tokens, Cloudflare tokens, or `--host` secrets to browser requests — and blocks browser requests to `environment.cloud-agents.internal` outright.

## Secret types & when to use each

Secrets can be scoped globally or to one or more repositories. (Repositories keep configuration tidy; they are not a hard security wall between agents because an agent can start another agent in another repository.)

| Kind | CLI / Tool | Where the value goes | Can sandbox code read it? | Approval |
| --- | --- | --- | --- | --- |
| **Request secret** (preferred) | `secrets set NAME --host api.example.com` | Injected by `Egress` as an HTTPS header (`Authorization: Bearer {secret}`, custom header, or Basic auth) outside the sandbox. | No (agent sees only a placeholder, unless the target server echoes headers). | None on use |
| **Environment secret** | `secrets set NAME --env` | Downloaded over `environment.cloud-agents.internal` into `/run` tmpfs (never included in backups or snapshots). | **Yes** — any process in the sandbox can read it. Use only when a tool must hold the raw value. | None on use |
| **Payment card / form text** | `--card` / `--typed`, used via `type_secret` | Redeemed from `Control` via a single-use ticket (`/typed/<ticket>`), filled into Chrome only on the exact target HTTPS host, masked as dots, and redacted from subsequent tool output. | Chrome holds the DOM value while filling; hostile code in the sandbox could inspect Chrome. | Required by default for new `--card` secrets (`--no-approve` opts out); optional for `--typed` text secrets via `--approve` or **Ask me each time** in Settings |
| **One-time form value** | `ask_owner` (`fill`) → `once:<field>` | Owner enters a password or 2FA code on a phone card (password managers work); stored in memory for 15 minutes for one `type_secret` call on one host, never persisted. | Same as `--typed` while Chrome holds it. | Owner submits the card |
| **Captured secret** | `keep_secret` | Platform clicks the site's "Create/Show" button, captures the generated secret (or OAuth client ID + secret), masks it on screen with dots, and posts it to `Egress` (`/kept/<ticket>`) directly into `Control`. | Never passes through the agent's transcript. | Required for global secrets or overwrites |
| **Owner details** | `owner_details` | Addresses, formatted phone numbers, and contact email for forms. | **Yes** (explicitly non-secret). | None |

Dangerous environment variable names (such as `LD_PRELOAD` or `NODE_OPTIONS`) are rejected when saving secrets.

## The Antigravity (`agy`) exception

When using a Google Antigravity subscription (`antigravity/*` models), provider terms require running the unmodified `agy` CLI rather than extracting its OAuth token into an external loop. `cloud-agents` accommodates this cleanly (`src/antigravity/`):

- `agy acp` runs inside the Cloudflare sandbox, driven by a local Node bridge (`bridge.mjs`) authenticated with a per-sandbox `BRIDGE_TOKEN` (so pages in Chrome cannot call localhost).
- The `Agent` DO runs a **shadow loop** (`provider.ts`) that forwards turns to the bridge and exposes platform tools back to `agy` as an authenticated loopback MCP server.
- Outbound connections to Antigravity hosts pass through a raw TLS byte tunnel (`leavesUntouched` in `src/egress-policy.ts`) so Google sees the CLI's own TLS fingerprint and no `CF-Worker` header.
- Session state (`/root/.gemini` SQLite + `brain/` files) backs up to R2 via `environment.cloud-agents.internal/antigravity/memory` so prompt caching survives sandbox restarts.

**Important trade-offs:** Because `agy` runs inside the sandbox, its sign-in file lives in the sandbox while running, `type_secret` output redaction does not cover `agy`'s native file/shell tools, and starting a child agent on a paired `runner:*` machine from an Antigravity agent always requires explicit owner approval.

## Cloudflare deploy guard & Workers Builds guard

If you store a `cloudflare-deploy` token so agents can deploy test copies or side projects, `Egress` intercepts every request carrying the `Bearer set-by-cloud-agents` placeholder and validates it structurally in `src/cloudflare-deploy.ts`:

- **Protected production:** Blocks writes and sensitive reads targeting `cloud-agents` (or non-test `cloud-agents-*` Workers), the live R2 buckets (`cloud-agents-files`, `cloud-agents-kb`), protected D1 databases, KV values, and container SSH.
- **Test-copy ownership:** Prevents one agent from overwriting or deleting another active agent's `cloud-agents-test-*` Worker (stale E2E copies older than 24 hours or inactive copies may be cleaned up).
- **Observability & GitHub writes:** Only agents started on the configured `SERVICE_REPO` can query live `cloud-agents` Worker logs or push to `SERVICE_REPO` with the general GitHub token.
- **Workers Builds guard:** When `CLOUDFLARE_BUILDS_TOKEN` is stored, `Egress` permits only `GET`, `HEAD`, and build retries — blocking build-configuration mutations.

> Still run `cloud-agents` in a **dedicated Cloudflare account** if you enable `cloudflare-deploy`, because other unrelated Workers in the same account remain manageable.

## Test-copy `/model-proxy/`

When an agent deploys a disposable `cloud-agents-test-*` Worker for end-to-end tests, `test_copy_login` never gives the test Worker your raw Anthropic key. Instead (`src/model-proxy.ts`):

1. `Control` mints a short-lived, revocable bearer token (`cloud-agents-lent-…`) stored only as a SHA-256 hash.
2. The test copy sends Anthropic requests to `https://<live-worker>/model-proxy/<owner>/api.anthropic.com/…`.
3. The stateless live Worker enforces the token's limits (**3 hours** or **2,000 requests**), restricts paths strictly to `/v1/messages*` and `/v1/models*`, strips forwarded client headers, attaches the owner's real Anthropic credential with `redirect: "manual"`, and automatically revokes the lent token when the test copy is deleted.
