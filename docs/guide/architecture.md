# System Architecture

> **Snapshot notice:** Describes `cloud-agents` as of commit `9948ccd2`.

`cloud-agents` separates **durable agent state**, **credential custody**, and **untrusted code execution** into distinct Cloudflare primitives. Every user gets an isolated control plane, every agent gets its own SQLite-backed Durable Object, and outbound sandbox traffic is mediated by a stateless proxy that injects credentials only outside the container.

## High-level topology

```mermaid
flowchart TB
  subgraph Clients["Entry Surfaces"]
    Web["Web PWA<br/>One-Time Pairing or<br/>Cloudflare Access"]
    API["CLI & Pi Roam<br/>Bearer Token on workers.dev"]
    Slack["Slack App<br/>HMAC-SHA256 Webhooks"]
    Webhooks["GitHub & Cloudflare<br/>Event Webhooks"]
    Portal["Portals (*.portal-domain)<br/>Worker-Signed Cookie"]
  end

  Worker["Stateless Edge Worker (src/index.ts)<br/>Auth, Routing, /model-proxy/, Tile Proxy"]

  subgraph ControlPlane["Per-Deployment & Per-Owner Durable Objects"]
    Dir["Directory DO (singleton)<br/>Users, SHA-256 Token Hashes,<br/>Slack Routing, OAuth State"]
    Ctrl["Control DO (per owner)<br/>Secrets, OAuth Grants, Fleet Index,<br/>Approvals, Project Snapshots, Egress Logs"]
    Sess["Sessions DO (per owner)<br/>SQLite Transcript Copy,<br/>Feedback, Sandbox & App Telemetry"]
  end

  subgraph Runtime["Execution Durable Objects & Containers"]
    Agent["Agent DO (1 per agent)<br/>PiHarness, Transcript, Signals,<br/>Watches, Schedules"]
    RunnerDO["Runner DO (owner:runnerId)<br/>WS Hibernation & Epoch Fence"]
    JobDO["Job DO (1 per job)<br/>Cron & Monthly Budget"]
    SpeechDO["Speech DO<br/>Voice Rooms & Samples"]

    CFSandbox["Sandbox Container<br/>Linux, Chrome, Waymote, pi-env"]
    RemoteVM["E2B / Sailbox VMs<br/>Managed Remote Linux"]
    LocalMac["Paired Runner Daemon<br/>Local Machine (Outbound WSS)"]
    JobsCont["Jobs Container<br/>Cron Scripts & KB Packer"]
    SpeechCont["Speech Container<br/>pi-speech (VAD/STT/TTS)"]
  end

  subgraph Boundary["Stateless Egress & Storage"]
    Egress["Egress & JobEgress (WorkerEntrypoint)<br/>Allowlist, Credential Injection,<br/>Deploy Guard, Guest Tunnel"]
    R2["R2 Buckets<br/>cloud-agents-files & cloud-agents-kb"]
    CFServices["Workers AI (Whisper)<br/>Cloudflare Media & Optional D1"]
    Upstream["Upstream APIs<br/>LLM Providers, GitHub, MCP Servers"]
  end

  Web --> Worker
  API --> Worker
  Slack --> Worker
  Webhooks --> Worker
  Portal --> Worker

  Worker --> Dir
  Worker --> Ctrl
  Worker --> Sess
  Worker --> Agent
  Worker --> RunnerDO
  Worker --> JobDO
  Worker --> SpeechDO
  Worker --> CFServices

  Ctrl <--> Agent
  Agent -.->|"alarm-driven copy"| Sess
  Agent --> CFSandbox
  Agent -->|"via Egress guestTunnel"| RemoteVM
  Agent --> RunnerDO
  RunnerDO <--> LocalMac
  JobDO --> JobsCont
  SpeechDO --> SpeechCont

  CFSandbox -.->|"intercepted HTTP/HTTPS"| Egress
  RemoteVM -.->|"loopback proxy stream"| Egress
  JobsCont -.->|"intercepted HTTPS"| Egress
  Agent -->|"MCP & Gmail API"| Egress
  Egress <--> Ctrl
  Egress --> Upstream

  Agent <--> R2
  Sess -.->|"monthly gzip archive"| R2
  JobDO --> R2
```

![Interactive architecture and linked statechart explorer in dark mode](../media/guide-architecture.png)

## Durable Objects (all 7)

Each Durable Object uses SQLite storage (`cloudflare.config.ts`) and updates lazily via `code_update_strategy: { mode: "deferred", max_delay: 3600 }`, letting active agents finish work for up to an hour during deploys.

| Durable Object | Instance naming | Responsibility |
| --- | --- | --- |
| `Directory` (`src/directory.ts`) | Singleton (`directory`) | Multi-user workspace directory: users, SHA-256 hashes of API (`ca_…`) and runner (`rnr_…`) tokens, Slack user/thread ownership claims, 30-minute one-time OAuth callback state routing, workspace default sharing, and cross-thread search index. Holds zero credentials or transcripts. |
| `Control` (`src/control.ts`) | Primary owner: `control`; members: `owner:<id>` | Isolated per-owner control plane: model keys, OAuth tokens, `--host`/`--env`/`--card`/`--typed` secrets, connector registry and serialized OAuth refresh locks, fleet index (read without waking idle agents), approvals, R2 file metadata, which project images there are and which agents need them, egress log ring buffer, paired runner presence, and lent test-copy login hashes. |
| `Agent` (`src/agent.ts`) | 1 per agent (`<agentId>`) | Durable Pi agent (`PiHarness`): full SQLite transcript, message delivery, tool execution, approval/child signals, GitHub/Cloudflare/runner watches, agent schedules, portal specs, and sandbox lifecycle coordination. |
| `Sessions` (`src/sessions-db.ts`, `src/sessions.ts`) | 1 per owner | Read-only SQLite analytics copy of every transcript for that owner (archived agents included), plus `feedback`, `sandbox_events`, and optional `app_events`. Powers `sessions_sql` and `cloud-agents sql`. |
| `Runner` (`src/runner.ts`) | `<owner>:<runnerId>` | WebSocket Hibernation bridge to one paired local machine. Multiplexes concurrent `pi-env` stdio sessions and optional outbound browsing tunnels with monotonic epoch fencing. |
| `Job` (`src/job.ts`) | 1 per scheduled job | Runs a headless container command on a cron schedule with monthly hour budgets, optional saved disk snapshots, R2 logs, and exit-code deferral — no LLM involved. |
| `Speech` (`src/speech.ts`) | Shared speech room host | Manages the live voice `pi-speech` container, proxying WebSocket voice rooms, voice listings, and TTS samples with a 15-minute idle timeout. |

## Stateless Workers & Entrypoints

- **Edge Router (`src/index.ts`)** — authenticates every request before serving assets or calling Durable Objects, routes Slack/GitHub/Cloudflare webhooks, handles Portal sign-in and proxying, serves proxied map tiles, and hosts `/model-proxy/` for test copies.
- **`Egress` (`src/egress.ts`)** — a `WorkerEntrypoint` bound with per-agent props (`owner`, `agentId`, `allowedDomains`, `target`). Intercepts every outbound sandbox HTTP/HTTPS request, runs the `guestTunnel` for E2B/Sailbox, proxies MCP calls pinned to connector origins, enforces the Cloudflare deploy guard, and answers internal sandbox endpoints on `environment.cloud-agents.internal`.
- **`JobEgress` (`src/job-egress.ts`)** — dedicated `WorkerEntrypoint` for `Job` containers: enforces per-job HTTPS domain allowlists and path-prefixed credential injection (Bearer, Basic, AWS SigV4 S3, or refreshed OAuth).

## Containers (all 3)

| Container image | Dockerfile | Role |
| --- | --- | --- |
| Sandbox (`<worker>-agent`) | `container/Dockerfile` | Debian Trixie Linux with Node, Go, Python, `git`, `gh`, `ripgrep`, `zstd`, `pi-env`, `kb`, document skills (LibreOffice, Pandoc, Poppler, Tesseract), and a Wayland desktop (`labwc`, `waymote`, Google Chrome, `agent-browser`, `cua-driver`). |
| Jobs (`<worker>-jobs`) | `container-jobs/Dockerfile` | Lightweight headless Debian image with Node, Python, `git`, `ffmpeg`, `squashfs-tools`, `pi`, and helpers (`run-job`, `pack-kb`, `sync-repo`). |
| Speech (`<worker>-speech`) | `container-speech/Dockerfile` | CPU-only `standard-2` container running `pi-speech` with bundled Silero VAD, Parakeet STT, and Supertonic 3 TTS weights. Starts with `enableInternet: false`. |

## Storage & Cloudflare bindings

- **Durable Object SQLite** — authoritative storage for agent transcripts, `Control` metadata/secrets, `Directory` identities, `Job` run history, and `Sessions` hot analytics.
- **R2 `cloud-agents-files`** — private object store holding:
  - `workspaces/<owner>/<agentId>/…` — rotating `tar+zstd` workspace backups and split large-file packs.
  - `files/<owner>/<fileId>` — uploaded attachments, `send_file` artifacts, live HTML pages, and native `ui` view payloads.
  - `profiles/<owner>/<profileId>` — `PROFILE_KEY`-encrypted Chrome profiles.
  - `jobs/<owner>/<job>/<runId>.log` — full scheduled job logs.
  - `sessions/<owner>/…` — gzipped monthly transcript archives offloaded from `Sessions`.
  - Antigravity CLI session memory snapshots (accessible only by that agent's sandbox).
- **R2 `cloud-agents-kb`** — optional published knowledge base (`kb-store.sqfs` squashfs image).
- **Workers AI** — Whisper speech-to-text for live browser dictation (live deployments only).
- **Cloudflare Media** — media processing binding for video/image handling.
- **Optional D1 (`VISITS`)** — optional binding for knowledge-base site-visit analytics.

## Querying history with `Sessions`

`Sessions` lets both owners (`cloud-agents sql`) and agents (`sessions_sql`) query transcripts, turns, tool calls, costs, `feedback`, `sandbox_events`, and `app_events` with SQLite SQL:

- **Alarm-driven copy:** Calling `copy()` schedules an immediate DO alarm rather than copying inline, avoiding Cloudflare's 16-hop subrequest chain limit across chained Durable Object calls. It fetches new rows from up to 8 agents in parallel.
- **Read-only by rollback:** Every SQL query runs inside `transactionSync()` and deliberately throws a `ROLLBACK` sentinel after reading up to 1,000 rows, guaranteeing no query can mutate the database.
- **Hot/cold storage lifecycle:** Tool results over 4,000 characters stay whole for 7 days, then trim to head + tail with on-demand hydration from the source `Agent` transcript when returned in query results. Messages older than 28 days (or once SQLite exceeds 6 GB) archive to gzipped R2 files and remain queryable via `sessions_sql` with `archive`.

## Four authentication surfaces

| Surface | URL | Auth mechanism | Scope |
| --- | --- | --- | --- |
| **API / CLI / Pi Roam** | `https://<worker>.workers.dev` | `API_TOKEN` (admin) or per-user `ca_…` bearer token | Full API for that owner (bypasses Cloudflare Access by design). |
| **Web PWA** | `https://<worker>.workers.dev` or `https://<CLOUD_AGENTS_DOMAIN>` | One-time pairing (`cloud-agents pair` → revocable `__Host-ca_session` cookie) for immediate web & phone PWA access without a custom domain; or Cloudflare Access JWT (`ACCESS_TEAM_DOMAIN`, `ACCESS_AUD`, `ACCESS_EMAILS`) as the optional hardening gate (automatically disables pairing once configured) | Restricted `/api/*` subset (`src/web.ts`): chats, approvals, settings, desktop, sandbox terminals, voice — cannot manage tokens, jobs, or runners. |
| **Portals** | `https://<agent>-<port>.<PORTAL_DOMAIN>` | Separate root domain; 60s HS256 ticket → 24h partitioned `HttpOnly` cookie | Proxies only that sandbox's port; no shared cookies with the control plane. |
| **Paired Runners** | `wss://<worker>.workers.dev/runners/<id>/connect` | Hashed `rnr_…` token verified in `Directory` + `Control` | Binds one local daemon to `<owner>:<runnerId>`. |

## Trust boundaries at a glance

1. **Tenant isolation:** Each workspace member has an isolated `Control` DO, `Sessions` DO, and `Runner` namespace. Sharing an agent with `view` is read-only; sharing with `prompt` intentionally grants that member access to the owner's tools, credits, and `sessions_sql` inside that agent.
2. **Credential isolation vs. delegated use:** Raw platform keys and `--host` secrets stay in `Control` and are injected by `Egress`. Code inside a sandbox still exercises those permissions on allowed hosts, and can read `--env` secrets, attached Chrome profiles, and Antigravity sign-in files.
3. **Production self-protection:** Even with a `cloudflare-deploy` token configured, `Egress` refuses mutations to `cloud-agents` itself, its live R2 buckets, protected D1 databases, KV values, and container SSH.

See [SECURITY.md](../../SECURITY.md) and [Credentials & Egress](credentials-and-egress.md) for the full threat model.
