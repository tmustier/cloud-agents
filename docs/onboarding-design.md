# Onboarding Design & Friction Audit

> **Status:** README-driven design specification for open-sourcing `tmustier/cloud-agents`.
> **Companion drafts:** [`docs/onboarding.md`](onboarding.md) (target human + agent guide) and [`.agents/skills/onboard/SKILL.md`](../.agents/skills/onboard/SKILL.md) (target agent skill). Every target command and endpoint described in those drafts is mapped to either existing code or the prioritized implementation checklist in [Section 8](#8-prioritized-implementation-checklist).

`cloud-agents` is a self-hosted control plane for durable Linux-sandbox agents on Cloudflare Workers, Durable Objects, and Containers. Most new users in late 2026 will not hand-edit twelve config files from a manual — they will clone the repository, open their local coding agent (Claude Code, Codex, Pi, Cursor, or Antigravity), and ask it to get them from zero to chatting with their first cloud agent on their phone.

This document audits the current onboarding friction on `origin/main` and `origin/open-source-prep`, designs a 3-tier progressive onboarding experience built around local-agent automation and secret safety, specifies the minimum auth and first-run UI changes needed to make phone access work in minutes, and ranks the concrete engineering work for pre-OSS launch vs. post-OSS follow-ups.

---

## 1. Fresh-User Friction Audit (Current State)

Audited across `origin/main` and `origin/open-source-prep` from `git clone` to a working cloud agent on desktop and iPhone.

### Summary of Top Friction Points

| # | Stage | Finding | Where | Severity |
| --- | --- | --- | --- | --- |
| 1 | Web / Phone Access | Opening `https://cloud-agents.<subdomain>.workers.dev` in any browser returns `401 {"error":"unauthorised"}`. There is no web sign-in screen, session cookie, or QR pairing flow; opening the UI on a phone requires owning a custom domain + configuring Cloudflare Zero Trust Access first. | `src/index.ts:385-398`, `src/access.ts:23-39`, `origin/open-source-prep:README.md` | **Blocker** |
| 2 | First-Deploy Secrets | The `open-source-prep` README snippet generates `API_TOKEN` and `PROFILE_KEY` into `.secrets.local`, runs `deploy`, and deletes `.secrets.local` without ever saving or printing either value — then immediately asks for `<API_TOKEN>`. `.secrets.local` is not in `.gitignore`, so a failed deploy leaves raw root secrets untracked in the repo. | `origin/open-source-prep:README.md`, `.gitignore` | **Blocker** + **Secret Risk** |
| 3 | Account Preflight | No upfront check for Workers Paid, Containers entitlement, R2 activation, or a registered `workers.dev` subdomain. On a fresh Cloudflare account, `GET /workers/subdomain` (404) and unactivated R2 (error `10042`) fail *after* 15–45 minutes of Docker builds and pushes. | `scripts/deploy.sh:56-66`, `scripts/images.mjs:53-58`, `cloudflare.config.ts:71-85` | **Blocker** |
| 4 | Deploy Ancestry Guard | `scripts/deploy.sh` fetches `origin/main` and refuses to deploy if `HEAD` is not a descendant. Blocks release tags, feature branches, diverged forks, and non-git tarballs on first deploy. | `scripts/deploy.sh:21-39` | **Blocker** |
| 5 | 3-Container First Build | `sandbox`, `jobs`, and `speech` containers are all unconditionally built sequentially for `linux/amd64` on first deploy (`wlroots`/`labwc` compiled from C, Chrome + LibreOffice, plus ~650+ MB HuggingFace speech models), even when the user does not use voice or scheduled jobs. | `cloudflare.config.ts:30-55, 92`, `scripts/images.mjs:18-22`, `container/Dockerfile`, `container-speech/models.txt` | **Blocker** / **High Friction** |
| 6 | Hardcoded Default Model & 0-Model Footgun | `DEFAULT_MODEL` is hardcoded to `anthropic/claude-opus-5-5` with no fallback to whichever provider the user configured. In the web UI with 0 providers connected, `ModelPicker` still shows `claude-opus-5-5` as selected, `MessageBox` stays enabled, and sending spawns an Agent DO that immediately errors. | `src/models.ts:15-16`, `src/index.ts:1665, 1723`, `web/new-agent.tsx:346-470`, `web/last-choice.ts:28-39` | **Blocker** / **High Friction** |
| 7 | Agent Secret-Leak Vectors | `cloud-agents config <url> <token>` and `slack-config --bot-token ... --signing-secret ...` accept raw secrets in CLI arguments (logged in shell history and agent transcripts). `tokens create` and `runners add` (without `--save`) print raw tokens to stdout. `login` fails in non-TTY subprocesses. | `cli/cloud-agents.ts:212-224, 392, 756, 1094-1114`, `cli/login.ts:36-43` | **Secret Risk** |
| 8 | Node Version & Silent Failure | `.node-version` pins `26.15.1` (no `.nvmrc`, no `package.json` `"engines"`). `cli/cloud-agents.ts` and `offline/start.ts` use `if (import.meta.main)` and native TypeScript execution; older Node versions either fail with `ERR_UNKNOWN_FILE_EXTENSION` or silently exit `0` with no output. | `.node-version`, `package.json`, `cli/cloud-agents.ts:1724`, `offline/start.ts:156` | **Blocker** / **High Friction** |

### Detailed Audit by Stage

#### Stage 1 — Prerequisites & Local Install
- **Node 26.15.1 with no `engines` check:** `npm ci --ignore-scripts` succeeds silently on Node 20/22, then `node cli/cloud-agents.ts --help` either crashes or prints nothing because `import.meta.main` is `undefined`.
- **`.npmrc` & `patches/`:** `patches/pi-durable-narrow-upsert.ts` is a Vite/Rolldown build plugin (`vite.config.ts:16, 26, 179`), not a `postinstall` script, so `npm ci --ignore-scripts` is safe. `.npmrc` sets `min-release-age=3` (npm 11+), which warns on older npm versions.
- **`cloud-agents` on `PATH`:** `package.json` maps `"cloud-agents": "./cli/cloud-agents.ts"` (`#!/usr/bin/env node`), while docs alternate between `node cli/cloud-agents.ts` and bare `cloud-agents` without explaining `npm link` or PATH/Node-version caveats (e.g. non-login shells resolving system Node instead of `mise`/`fnm`).

#### Stage 2 — Local Offline Tryout (`npm run dev:offline`)
- **`.env` interferes with offline mode:** `cloudflare.config.ts:7-24` unconditionally loads `.env` and validates `PORTAL_DOMAIN` before `offline/config.ts` strips containers. A half-edited `.env` breaks `npm run dev:offline`.
- **Misleading auth parity:** `offline/sign-in.ts:10-26` synthetically injects `Authorization: Bearer offline` for same-origin browser requests, and `offline/start.ts:61-74` auto-seeds a fake `anthropic` key and `superhuman` connector. Users see a seamless browser UI on `localhost:8788`, creating a sharp surprise when deployed `workers.dev` returns `401`.
- **Config clobbering:** `origin/open-source-prep:README.md` suggests `node cli/cloud-agents.ts config http://localhost:8788 offline`, overwriting `~/.config/cloud-agents/config.json`, whereas `offline/start.ts:163` recommends scoped env vars (`CLOUD_AGENTS_URL=... CLOUD_AGENTS_TOKEN=offline`).
- **Stale `.dev.vars.example`:** Contains only `API_TOKEN=change-me` (9 chars, no `PROFILE_KEY`) and is unused by `--mode offline` (which reads `.dev.vars.offline`).

#### Stage 3 — Cloudflare Account & Config Setup
- **`CLOUD_AGENTS_OWNER` validation mismatch:** `src/auth.ts:33-42` enforces `/^[a-z0-9][a-z0-9._-]{0,31}$/` and forbids `control`, `directory`, `admin`, `system`, `owner`, `default`. `scripts/deploy.sh` on `open-source-prep` only rejects `owner` and `admin`, letting `default` or `Alice` deploy and fail later at runtime. `cloudflare.config.ts:25` falls back to `"owner"` if run outside `deploy.sh`.
- **Unregistered `workers.dev` subdomain & unactivated R2:** Fresh dedicated Cloudflare accounts have neither a `workers.dev` subdomain (`GET /workers/subdomain` → 404) nor R2 enabled (error `10042` during `cf deploy` auto-provisioning of `cloud-agents-kb` and `cloud-agents-files`). Both fail only *after* container builds finish.
- **Wrangler vs. `cf` auth & token expiry:** `scripts/deploy.sh` reads Wrangler's OAuth token (`wrangler auth token --json`) once at startup unless `CLOUDFLARE_API_TOKEN` is already set. Running `npx cf login` instead of `npx wrangler login` fails; a stray `CLOUDFLARE_API_TOKEN` from another project silently overrides Wrangler; and a 25-minute first Docker build can outlive Wrangler's short-lived OAuth access token, causing `cf deploy` to fail with `401`/`403` at the finish line.

#### Stage 4 — Deploy & Container Image Builds
- **Unconditional sequential 3-image `linux/amd64` build:** On Apple Silicon (M1–M4) under Colima, Docker Desktop, or OrbStack, compiling `wlroots` + `labwc` and building `sandbox`, `jobs`, and `speech` (with ~650+ MB of HuggingFace voice models) takes 15–45+ minutes and pushes multiple GB.
- **Containerd snapshotter push drops:** Docker Desktop (which now enables containerd image store by default on recent versions) and Colima can stall or drop layer uploads to `registry.cloudflare.com` (`moby/moby#48214`); `scripts/images.mjs` retries only 4 times and prints maintainer-internal fallback instructions (`build-images` branch / `scripts/test-copy.sh`) when Docker is unavailable.
- **Hidden build-time network fetches & cache churn:**
  - `scripts/prepare-container.mjs` fetches the latest Linux Chrome version from Google and writes `container/chrome-version`, invalidating the multi-GB sandbox image cache on every Chrome point release.
  - `scripts/prepare-skills.mjs` fetches from GitHub and rewrites tracked `src/skills.json`, dirtying the git working tree.
  - `vite.config.ts:183-204` (`linux-daemon` plugin) downloads ~43 MB of pinned Debian/Node/PyPI packages (`node-v26.15.1-linux-x64.tar.xz`, `pillow`, `zstd`, `squashfuse`, etc.) into static Worker assets on every build even if E2B/Sailbox is unused.
- **`.github/workflows/images.yml`:** Only checks builds (`push: false`) for 2 of 3 images (omits `container-speech`), so forking does not give users prebuilt images.

#### Stage 5 — Secrets & CLI Bootstrap
- **README `.secrets.local` trap:** Deletes `.secrets.local` before the user captures `API_TOKEN` or backs up `PROFILE_KEY`, and `.secrets.local` is absent from `.gitignore`. Also, `cf deploy --secrets-file` expands `$VAR` from `process.env` in dotenv files, and `deploy.sh`'s 32-char `API_TOKEN` length check is bypassed when `API_TOKEN` is only in `.secrets.local`.
- **Missing secrets on bare `npm run deploy`:** Deploying without `--secrets-file` succeeds with empty `API_TOKEN` (locking out all API calls) and empty `PROFILE_KEY` (silently disabling Chrome profiles).

#### Stage 6 — First Model, GitHub, and Web/Phone Day-0 Empty States
- **Provider ID ambiguity:** `cloud-agents creds key <provider>` accepts any string without validating against known `pi-ai` provider IDs (e.g., `creds key claude` silently succeeds and does nothing). There is no `cloud-agents models` or `providers` CLI command.
- **GitHub scope mismatch:** `cloud-agents creds github` uploads `gh auth token`, which often lacks `admin:repo_hook` (needed for `github_watch`) and `workflow`, whereas the web UI's token link (`web/settings-keys.tsx:13`) requests `repo,workflow,read:org,admin:repo_hook`.
- **Day-0 Web UI empty states (`web/`):**
  - On phone (`/`), `AgentList` (`web/agent-list.tsx:419`) shows only `"No agents yet. Start one with +."` — nothing tells the user they have 0 models until they tap `+`.
  - On desktop (`/`), `NewAgent` (`web/new-agent.tsx:346-353`) shows a plain text notice, yet leaves `ModelPicker` displaying `claude-opus-5-5` and `MessageBox` enabled, letting a user create an immediately-failing agent.
  - `web/settings-models.tsx:30-39, 163-209` promotes `Radius` into a dedicated top card above Anthropic, OpenAI, and xAI — confusing for generic OSS users. `web/connector-directory.tsx:9-23` similarly leads with `superhuman`, `granola`, and `attio` ahead of general developer tools.
  - `web/set-up-by-agent.tsx` already demonstrates a great pattern (`"Have an agent set it up"`), currently hardcoded only to Google OAuth apps (`web/connector-forms.tsx:192, 249`) and missing a 0-model guard.
  - iPhone Home Screen PWA (`web/home-screen.tsx`, `web/notifications.tsx`, `src/web-push.ts`) is already well-built (VAPID keys auto-generate in `Control`), **except** iOS standalone PWAs have an **isolated cookie jar** separate from Safari, so signing in in Safari does not automatically sign in the installed Home Screen app.

#### Stage 7 — Day-2 Optional Features
- **Cloudflare Access sharp edges:** `ACCESS_TEAM_DOMAIN` fails silently if prefixed with `https://` (`src/access.ts:18, 69` prepends `https://` unconditionally); partial `ACCESS_*` gives a generic `401` with no hint of which var is missing; `scripts/check-settings.mjs` refuses to clear `ACCESS_*` once set, with no documented `"off"` sentinel (unlike `PORTAL_DOMAIN=off`).
- **Portals (`PORTAL_DOMAIN`):** Requires a second distinct root domain, `CLOUD_AGENTS_DOMAIN` already configured, manual `AAAA * 100::` proxied DNS, and Cloudflare Advanced Certificate Manager ($10/mo) for wildcard subdomains.
- **Slack:** Requires hand-editing two `YOUR-SUBDOMAIN` placeholders in `slack-app-manifest.yaml`, passes tokens as CLI args in `slack-config`, and requires a separate `cloud-agents users add <owner> --slack U...` step that is easy to miss.
- **Paired Mac Runner (`scripts/install-mac-runner.sh`):** Hardcodes `NODE_BIN` at install time and omits `nvm`/`fnm`/`mise` shims from the LaunchAgent `PATH`.
- **Fresh-install defaults:** `KNOWLEDGE_BASE` is unset by default, so agents are told about `kb` even when `cloud-agents-kb` is empty (setting `KNOWLEDGE_BASE=off` cleanly omits it on `open-source-prep`). When deploying without `.env` from a non-fork clone, `scripts/live-settings.mjs:53-65` auto-infers `SERVICE_REPO=tmustier/cloud-agents` from `origin`.

---

## 2. Target Onboarding Journey (3 Progressive Tiers)

The guiding principle is **progressive disclosure + minimal human touchpoints**: get a developer from clone to a real running cloud agent on their laptop and phone in minutes, with only the truly unavoidable human steps, and defer every optional subsystem to Day 2 — where **their first cloud agent itself** can help configure most of it.

```text
Tier 0 (30 sec)              Tier 1 (~5-10 min)                   Tier 2 (Day 2, on demand)
Zero accounts, zero Docker   Minimal paid deploy + phone access   Local agent OR first cloud agent
──────────────────────────   ──────────────────────────────────   ────────────────────────────────
npm ci --ignore-scripts      1. Agent runs `doctor --json`        • GitHub (`creds github` / PAT)
npm run dev:offline          2. Human: Wrangler login + owner     • MCP Connectors (cloud agent!)
Open http://localhost:8788   3. Agent: `init` + `deploy`          • Custom domain + CF Access
Explore UI, CLI, approvals   4. Human: 1 model + `pair` (QR)      • iPhone PWA + Web Push
                             5. Agent: smoke test + MCP wiring    • Portals, Slack, Mac Runner,
                                                                    E2B/Sailbox, Workers Builds
```

### Tier 0 — 30-Second Local Tryout (Zero Accounts, Zero Docker)

- **Goal:** Immediate hands-on exploration of the web UI, approvals, schedules, sharing, and CLI before creating or billing a Cloudflare account.
- **Commands:**
  ```sh
  npm ci --ignore-scripts
  npm run dev:offline
  ```
- **Improvements over today:**
  - `offline/config.ts` ignores `.env` domain/portal settings so partial deployment setup never breaks offline mode.
  - CLI examples use `CLOUD_AGENTS_URL=http://localhost:8788 CLOUD_AGENTS_TOKEN=offline` instead of overwriting `~/.config/cloud-agents/config.json`.
  - `offline/start.ts` prints a crisp footer pointing to `docs/onboarding.md` when ready to deploy for real.

### Tier 1 — ~5–10 Minute Agent-Driven Minimum Deploy (Desktop + Phone)

- **Minimal prerequisites:**
  1. Dedicated Cloudflare account with **Workers Paid** ($5/mo) and **R2** enabled.
  2. Node `26.15.1` (`.node-version`).
  3. Docker with `linux/amd64` support for the initial container build.
  4. One model provider (API key or OAuth sign-in: Anthropic, OpenAI/Codex, Google/Antigravity, OpenRouter, or xAI).
- **Explicitly deferred out of Tier 1:** custom domain, Cloudflare Access, GitHub token, Slack, Portals, Knowledge Base (`KNOWLEDGE_BASE=off` default on fresh `init`), E2B/Sailbox, paired runners, Workers Builds, and (once P2 lands) optional `speech`/`jobs` container images.
- **Only 2 decisions required from the human:**
  1. `CLOUD_AGENTS_OWNER` handle (validated upfront against `src/auth.ts` rules).
  2. First model provider.

#### Batched Human/Agent Choreography (At Most 2 Human Touchpoints)

| Phase | Actor | Actions |
| --- | --- | --- |
| **1. Preflight** | **Local agent** | Runs `node cli/cloud-agents.ts doctor --json`. Checks Node version, `node_modules`, Docker daemon + `linux/amd64` + containerd snapshotter warning, Wrangler login + available accounts, Cloudflare account readiness (Workers Paid, R2 activation, `workers.dev` subdomain), `.env`, and CLI config. Installs deps (`npm ci --ignore-scripts`) if needed. |
| **2. Human Handoff #1** | **Human** | All account prerequisites in one shot: run `npx wrangler login` if not signed in; activate Workers Paid / R2 / `workers.dev` subdomain via direct Cloudflare dashboard links printed by `doctor` if missing; confirm target account ID (if multiple) and `CLOUD_AGENTS_OWNER`. |
| **3. Provision & Deploy** | **Local agent** | Runs `node cli/cloud-agents.ts init --account <id> --owner <owner>` (writes `.env` with `KNOWLEDGE_BASE=off`, generates `API_TOKEN` + `PROFILE_KEY` in-process into `.secrets.local` (`0600`), saves `~/.config/cloud-agents/config.json` (`0600`) — zero secret bytes printed). Tells the human where to back up `PROFILE_KEY` if they plan to save Chrome profiles. Runs `node cli/cloud-agents.ts deploy` (auto-passes `--secrets-file .secrets.local`, refreshes Wrangler OAuth token right before `cf deploy` after long container builds, deletes `.secrets.local` only after deploy succeeds, and verifies `GET /whoami`). |
| **4. Human Handoff #2** | **Human** | Two quick actions: (a) run `node cli/cloud-agents.ts pair` to open the desktop web UI and scan the QR code on iPhone (plus optional Add to Home Screen using the 8-char backup code inside the standalone PWA); (b) connect Model #1 right inside the Day-0 web UI card (or in their own terminal via `cloud-agents creds key <provider>` / `cloud-agents login <provider>`). |
| **5. Verify & Wire MCP** | **Local agent** | Runs `cloud-agents doctor --json` to confirm ≥1 model is configured, runs a live smoke agent (`cloud-agents start --wait "Check your sandbox environment and reply in one sentence"` — auto-selecting the user's configured default model!), optionally wires up the local MCP server (`cloud-agents mcp install --detect`), and hands the user the Tier 2 menu. |

### Tier 2 — Day-2 Progressive Upgrades (Local Agent OR First Cloud Agent)

Once Tier 1 is live with one working model and a paired browser/phone, **the user's own first cloud agent** has a Linux sandbox, Chrome desktop (`ui` kind `desktop`), `ask_owner` (with `secret`, `connect`, and `fill` cards), `connect_account`, and `keep_secret`. That splits Day-2 upgrades cleanly into what the **first cloud agent** handles best vs. what stays with the **local coding agent**:

| Upgrade | Best Driven By | Mechanism |
| --- | --- | --- |
| **GitHub repos & webhooks** | **Local agent** (`cloud-agents creds github` — safe, never prints token) OR **Cloud agent** (`ask_owner` `secret` / Settings → Connections) | Unlocks `--repo owner/name` and `github_watch`. `doctor` / `creds github` checks for `admin:repo_hook` scope and suggests `gh auth refresh -s admin:repo_hook,workflow` if absent. |
| **MCP Connectors (Linear, Notion, Gmail, Google Calendar/Drive, ~150 apps)** | **First cloud agent** | Uses `connect_account`, `ui` (`desktop`), `ask_owner` (`connect`), and `keep_secret` (`app`) for Google OAuth apps — zero manual secret copying (extends existing `web/set-up-by-agent.tsx`). |
| **API / Payment / Form Secrets & Owner Details** | **First cloud agent** | Cloud agent requests secrets on demand with `ask_owner` (`secret`) or captures them from websites with `keep_secret`; user fills addresses/phone in Settings → Your details. |
| **iPhone Home Screen PWA + Web Push** | **Human (30 sec)** | Safari → Share → Add to Home Screen → enter 8-char pairing code once inside PWA → enable Notifications in Settings (VAPID keys auto-provision in `Control`). |
| **E2B / Sailbox Sandboxes** | **First cloud agent** OR **Local agent** | Add `e2b`/`sailbox` key via Settings / `ask_owner` (`secret`) / `creds key`, run `node scripts/e2b-templates.mjs` (for E2B), switch via `cloud-agents sandbox-provider`. |
| **Custom Domain + Cloudflare Access** | **Local agent** (`.env` + `deploy`) + Human/Cloud agent in CF Zero Trust | Set `CLOUD_AGENTS_DOMAIN`, `ACCESS_TEAM_DOMAIN` (normalized to strip `https://`), `ACCESS_AUD`, `ACCESS_EMAILS` and redeploy. Upgrades browser auth from `__Host-ca_session` to SSO and unlocks multi-user workspaces. |
| **Portals (`PORTAL_DOMAIN`)** | **Local agent** + Cloudflare DNS | Separate registered domain + `AAAA * 100::` proxied + `PORTAL_DOMAIN` in `.env` + redeploy. |
| **Slack Front End** | **Local agent** or **Cloud agent** + Human | Generate manifest with user's subdomain prefilled, store tokens via secret-safe `slack-config` (TTY / `--value-cmd`), link owner Slack ID (`users add <owner> --slack U...`). |
| **Paired Local Runner (`runner:<id>`)** | **Local agent** (must run on target Mac/Linux host) | `cloud-agents runners add mac --save` + `scripts/install-mac-runner.sh` (updated to preserve version-manager PATHs). |
| **Workers Builds Auto-Release (`release` branch)** | **Human** + **Local agent** | Connect repo in Cloudflare Workers Builds watching `release`; future releases move `release` via `gh api`. |

---

## 3. Agent-Driven Onboarding Architecture & Repo Artifacts

### Cross-Agent Discovery Layout

Coding agents in late 2026 converge on `.agents/skills/<name>/SKILL.md` (auto-discovered by Codex, Pi, Cursor, and Antigravity), with `.claude/skills/` used by Claude Code and a universal copy-paste prompt in `README.md` for any other agent:

```text
README.md                          # Short human overview + copy-paste agent onboarding prompt
docs/onboarding.md                 # Canonical human + agent step-by-step guide (Tier 0 → 1 → 2)
docs/onboarding-design.md          # This document: friction audit, architecture, implementation plan
.agents/skills/onboard/SKILL.md    # Concise, executable agent skill (points to docs/onboarding.md)
.claude/skills/onboard             # Optional relative symlink -> ../../.agents/skills/onboard
```

**Design principle (matching `AGENTS.md`):** The onboarding skill and guide state **facts, mechanics, and tradeoffs** ("`cloud-agents init` writes secrets to `0600` files without printing them so they stay out of transcripts"), rather than inventing arbitrary rules ("never do X", "always stop at Y").

### Ready-to-Drop `README.md` Onboarding Section (for Workstream 1)

```markdown
## Quick start

### Set up with your coding agent (recommended)

Clone this repository and paste this into Claude Code, Codex, Pi, Cursor, or Antigravity:

> Set up `cloud-agents` for me following `docs/onboarding.md`. Start with `node cli/cloud-agents.ts doctor --json`, then walk me through either Tier 0 (local offline tryout) or Tier 1 (minimal Cloudflare deploy with desktop and phone access).

Your agent handles preflight checks, secret-safe initialization, deployment, and verification while keeping tokens out of its transcript, and pauses only for your Cloudflare login, first model sign-in, and phone QR scan.

### Try locally in 30 seconds (no Cloudflare account or Docker)

Requires Node `26.15.1` (see [`.node-version`](.node-version)).

```sh
npm ci --ignore-scripts
npm run dev:offline
```

Open `http://localhost:8788` to explore the UI, approvals, schedules, and CLI (`CLOUD_AGENTS_URL=http://localhost:8788 CLOUD_AGENTS_TOKEN=offline node cli/cloud-agents.ts ls`) with a stand-in echo model.

When you are ready to deploy to Cloudflare, follow [docs/onboarding.md](docs/onboarding.md) (or ask your coding agent to run it for you).
```

---

## 4. Secret-Safe Agent Automation Protocol

When a local coding agent runs shell commands during onboarding, everything in command arguments, stdout, and stderr enters the agent's transcript and model context. Onboarding therefore treats **secret bytes as file- and TTY-only**:

| Secret | Generated / Supplied By | How It Stays Out of Agent Context |
| --- | --- | --- |
| `API_TOKEN` & `PROFILE_KEY` | `cloud-agents init` (in-process `crypto.randomBytes(32).toString("hex")`) | Written directly to `.secrets.local` (`0600`, added to `.gitignore`) and `~/.config/cloud-agents/config.json` (`0600`). Stdout prints only masked confirmation (`API_TOKEN: generated (64 hex chars)`). `PROFILE_KEY` backup uses `--backup-profile-key <path>` (`0600`) or tells the human to copy it from `.secrets.local` into their password manager before `deploy` unlinks `.secrets.local`. |
| First deploy upload | `cloud-agents deploy` | Auto-detects `.secrets.local`, passes `--secrets-file .secrets.local` to `cf deploy`, and unlinks `.secrets.local` **only after** `cf deploy` exits 0 (so a failed Docker push never destroys unsaved generated keys). Also uses JSON format (`.secrets.local.json`) or escapes `$` to avoid `cf` dotenv `$VAR` expansion. |
| Model API keys & OAuth sign-ins | Human in paired web UI (**Settings → Models**) OR human in their own terminal (`creds key` / `login`) | Agent does not ask the human to paste API keys into chat. `creds key` refuses non-TTY stdin unless `--value-cmd` is used (or the human runs it directly in their terminal). Web UI OAuth and key forms send credentials straight from browser to Worker. |
| GitHub token | `cloud-agents creds github` | Already safe: reads `gh auth token` via `execFileSync` inside Node and `PUT`s directly to `/credentials/github` without printing it. |
| Slack bot token & signing secret | `cloud-agents slack-config` | Upgrade to accept `--bot-token-cmd` / `--signing-secret-cmd` or hidden TTY prompts via `cli/secrets.ts`, replacing raw argv flags. |
| Browser/phone pairing code | `cloud-agents pair` | Short-lived (5 min), single-use, SHA-256 hashed in `Directory`. `--open` launches the browser directly without printing the `#<token>` URL; `--qr` renders to `/dev/tty` when available (and even if printed, the code is single-use and expires in 5 minutes). |
| `config`, `runners add`, `tokens create` | CLI flags | Add `config <url> --token-file <path>` / `--token-cmd` / hidden TTY prompt (deprecating raw `<token>` in argv). Default `runners add` to `--save` (writing `~/.config/cloud-agents/runners/<id>.json` with `0600` instead of printing `rnr_...`). Add `--save-config` or masked output options where appropriate. |

### New & Enhanced CLI Commands

1. **`node cli/cloud-agents.ts doctor [--json]`** (read-only, safe to run before and after deploy):
   - Checks:
     - Node version vs. `.node-version` (with clear install hint via `fnm`/`mise`/`nvm` if mismatched).
     - `node_modules` presence.
     - Docker daemon running, `linux/amd64` build capability (`docker buildx` / Rosetta check on Apple Silicon), and whether Docker's containerd snapshotter is enabled (warns with the exact `moby/moby#48214` fix before starting a 20-minute build).
     - Wrangler login (`wrangler whoami`) and list of available Cloudflare account IDs/names, plus warning if an ambient `CLOUDFLARE_API_TOKEN` env var is overriding Wrangler.
     - Cloudflare account readiness (when `CLOUDFLARE_ACCOUNT_ID` is known): Workers Paid plan / Containers registry credentials check, R2 activation check (`GET /accounts/:id/r2/buckets`), and `workers.dev` subdomain check (`GET /accounts/:id/workers/subdomain`) — returning exact Cloudflare Dashboard deep links for any missing prerequisite.
     - `.env` presence and non-secret key validation (`CLOUD_AGENTS_OWNER` validated with the exact `normalizeOwnerId` rule from `src/auth.ts`; `ACCESS_TEAM_DOMAIN` checked for stray `https://`; partial `ACCESS_*` flagged).
     - `~/.config/cloud-agents/config.json` presence (URL + `hasToken: true`, never the token).
     - If deployed: live `GET /whoami`, `GET /credentials` (configured provider names only), `GET /models` count, GitHub token presence + scope check (`admin:repo_hook`), and MCP client registration status.
   - Exit code `0` when ready for the requested stage, non-zero with structured `issues[]` (`{ code, severity, message, fix, url }`) so agents can act programmatically.

2. **`node cli/cloud-agents.ts init --account <id> --owner <owner> [--backup-profile-key <path>] [--force]`** (idempotent):
   - Validates `owner` against `src/auth.ts` (`VALID_OWNER` + `RESERVED_OWNERS`).
   - Queries Cloudflare API for the account's `workers.dev` subdomain (if missing, offers to register one via `PUT /accounts/:id/workers/subdomain` or prints the dashboard link).
   - Writes `.env` with `CLOUDFLARE_ACCOUNT_ID`, `CLOUD_AGENTS_OWNER`, and `KNOWLEDGE_BASE=off` (preserving any existing optional vars on re-run).
   - If `.secrets.local` does not exist and Worker is not yet deployed: generates 32-byte random `API_TOKEN` and `PROFILE_KEY` in-process, writes `.secrets.local` (`0600`), writes `~/.config/cloud-agents/config.json` (`0600`) pointing to `https://cloud-agents.<subdomain>.workers.dev`, and optionally copies `PROFILE_KEY` to `--backup-profile-key` (`0600`). Prints zero secret bytes.

3. **`node cli/cloud-agents.ts deploy [--first]`**:
   - Runs fast preflight checks (account, R2, `workers.dev` subdomain, Docker) *before* invoking `scripts/images.mjs`.
   - Wraps `scripts/deploy.sh`: automatically skips the `origin/main` ancestry refusal when the Worker does not yet exist (`404` on Worker lookup) or `--first` is passed.
   - Refreshes Wrangler's OAuth token (`wrangler auth token --json`) *after* `scripts/images.mjs` finishes and *before* `cf deploy` runs, preventing token-expiry failures after slow first container builds.
   - Automatically passes `--secrets-file .secrets.local` when present and removes `.secrets.local` only after `cf deploy` succeeds.
   - Verifies live `GET /whoami` and prints the live Worker URL plus next step (`cloud-agents pair`).

4. **`node cli/cloud-agents.ts pair [--open] [--qr] [--label <name>]`**:
   - Calls `POST /web-sessions/pair`, opens the browser (`--open`) or displays the desktop URL (`https://<worker>/pair#<token>`), an ASCII QR code for iPhone camera scanning, and an 8-character human-typeable backup code (for iOS standalone Home Screen PWAs).
   - Companion commands: `cloud-agents sessions ls` and `cloud-agents sessions revoke <id|--all>`.

5. **`node cli/cloud-agents.ts models`** (quick lookup):
   - Lists configured providers and available `provider/model` IDs from `GET /models`, and validates `<provider>` in `creds key` against known `pi-ai` providers (with `--custom` flag if intentionally adding a custom provider).

---

## 5. Browser & Phone Auth Without Custom Domain (Tier 1 Unblocker)

Today, `serveWeb` (`src/index.ts:385-398`) accepts only `Authorization: Bearer <token>` or a Cloudflare Access JWT (`cf-access-jwt-assertion`). Without a custom domain + Cloudflare Access, opening the Worker in Chrome or Safari returns `401 {"error":"unauthorised"}`.

### Proposed Pairing & Session Cookie Architecture

1. **Pairing creation (`POST /web-sessions/pair`, bearer-authenticated):**
   - Generates a 256-bit random pairing token and an 8-character Crockford-base32 backup code (e.g. `ABCD-EFGH`).
   - Stores SHA-256 hashes of both in `Directory` DO with `expiresAt = now + 5 min`, `used = false`, `attempts = 0` (backup code locked after 5 failed attempts), bound to `{ owner, role }`.
   - Returns `{ pairUrl: "https://<origin>/pair#<token>", backupCode, expiresAt }`.
   - Using the URL **fragment (`#`)** ensures the pairing token is never sent in HTTP request paths, Cloudflare logs, or `Referer` headers.

2. **Pairing & Sign-In Page (`GET /pair` and unauthenticated HTML `GET /`):**
   - Active **only when `accessSettings(env) === undefined`** (once Cloudflare Access is configured, Access is the sole browser auth path — no shadow auth on the custom domain).
   - Serves a tiny, self-contained HTML page (`src/sign-in-page.ts`, strict CSP, no SPA bundle):
     - On `GET /pair` with `#<token>`: renders a single `"Sign in to cloud-agents"` button (requiring an explicit tap/click prevents iMessage/Slack/browser link previewers from consuming the one-time token).
     - On `GET /` (or when opening the installed iOS Home Screen PWA, whose cookie jar is isolated from Safari): renders a single input accepting either the 8-character backup code or `API_TOKEN`.
   - Submits same-origin `POST /auth/session` with `{ token }` or `{ backupCode }`.

3. **Session Minting (`POST /auth/session`):**
   - Atomically consumes the pairing token/code (or constant-time verifies `API_TOKEN` / user token) in `Directory`, creates a revocable web session row (`id`, `tokenHash`, `owner`, `role`, `label` from User-Agent, `createdAt`, `expiresAt = 30d`, `revokedAt`), and sets:
     ```http
     Set-Cookie: __Host-ca_session=<32-byte-hex>; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=2592000
     ```
   - Redirects to `/`.

4. **Request Authentication & Precedence (`src/index.ts:serveWeb`):**
   1. `authenticate(request, env)` — Bearer token (CLI, Pi, runners, offline).
   2. `signedIn(request, env)` — Cloudflare Access JWT (when all three `ACCESS_*` vars are configured).
   3. `signedInByCookie(request, env)` — `__Host-ca_session` resolved via `Directory.resolveWebSession(hash)`, enabled **only** when `accessSettings(env) === undefined`.
   - `POST /api/logout` revokes the current session in `Directory` and clears the cookie.
   - `GET /api/whoami` returns `authMode: "access" | "session" | "token"` so the UI can show active sessions and a gentle upgrade nudge to Cloudflare Access.

### Security Alignment with `SECURITY.md`

- **Strictly stronger than browser bearer tokens:** `SECURITY.md` already defines `workers.dev` as protected by `API_TOKEN`. Exchanging a 5-minute single-use pairing code for a revocable `__Host-ca_session` cookie keeps `API_TOKEN` out of browser storage (`localStorage`/JS), protects the cookie with `HttpOnly` + `Secure` + `__Host-` prefix, and allows revoking a lost phone without rotating `API_TOKEN` across all runners and CLIs.
- **Narrower surface:** `serveWeb` still applies `webRefusal` (`src/web.ts:111-122`), so a browser session cookie cannot access admin token/runner/job routes and requires same-origin `Origin` headers on all non-GET `/api/*` requests and WebSocket upgrades (preventing CSRF alongside `SameSite=Lax`).
- **Clean Access cutover:** The moment `CLOUD_AGENTS_DOMAIN` + `ACCESS_*` are configured, cookie auth turns off automatically and Cloudflare Access governs browser sign-in.

---

## 6. In-App First-Run Experience (`web/`)

### Fixing the Day-0 Footguns (Pre-OSS)

1. **Dynamic default model fallback (`src/models.ts`, `src/index.ts`):**
   - If the requested `model` is omitted on `POST /agents` or `POST /said`, use the owner's configured default model or the first available model from `modelsOf(...)` rather than blindly falling back to `anthropic/claude-opus-5-5`.
   - If the owner has 0 credentials for the requested provider, return a clear `400` (`"No credentials configured for <provider>. Connect a model under Settings → Models or run cloud-agents creds key."`) instead of creating a dead Agent DO.
2. **Honest 0-model UI state (`web/new-agent.tsx`, `web/model-picker.tsx`, `web/last-choice.ts`):**
   - When `models.models.length === 0`, show `"No model connected"` in `ModelPicker` (never a phantom `claude-opus-5-5`) and disable `MessageBox` with a direct CTA to connect a model.
3. **Day-0 "Connect a model" card on `/` (both phone and desktop):**
   - When `agents.length === 0 && models.models.length === 0`, render a clean first-run card in `AgentList` (phone) and `NewAgent` (desktop) with one-tap options for **Anthropic**, **OpenAI**, **Google**, and **Other / Custom provider**, reusing the existing OAuth + API-key forms from `web/settings-models.tsx`.
4. **Neutral OSS provider defaults (`web/settings-models.tsx`, `web/connector-directory.tsx`):**
   - Demote `Radius` out of its dedicated top card and `USUAL` list into the standard `"Add provider"` directory unless the user already has a `radius` credential.
   - Reorder `FIRST` featured connectors in `web/connector-directory.tsx` for general open-source developers (e.g., GitHub, Linear, Notion, Gmail, Google Calendar, Slack).

### Day-0 Starter Experience & Generalized `SetUpByAgent` (Post-OSS Fast-Follow)

Once ≥1 model is connected and `agents.length === 0`:
- **Two 1-tap starter prompts:**
  1. *"Try your first cloud agent"* — checks its sandbox environment and summarizes what it can do.
  2. *"Help me finish setting up cloud-agents"* — launches an onboarding cloud agent that checks missing credentials/connectors and walks the user through GitHub, Connectors, Secrets, and optional integrations using `ask_owner`, `connect_account`, and `keep_secret`.
- **Dismissible "Finish setup" checklist** (auto-hides once dismissed or at ≥3 agents):
  - `✓ Connect a model`
  - `○ Connect GitHub` (opens Settings → Connections GitHub form)
  - `○ Connect your apps` (`/settings/connections`)
  - `○ Install on phone & enable notifications` (inline `AddToHomeScreen` + `Notifications`)
  - `○ Upgrade to custom domain + Cloudflare Access` (shown when `authMode === "session"`)
- **Generalize `web/set-up-by-agent.tsx`:** Refactor from Google-OAuth-only into a reusable `"Have an agent set it up"` launcher (with a `models.length > 0` guard) for Cloudflare Access, Slack, and Mac Runner setup.

---

## 7. Integration with Workstream 3 (Local Agent MCP Server)

Workstream 3 adds an MCP server (`cloud-agents mcp` over local stdio, plus optional remote Streamable HTTP `/mcp`) so a developer's local coding agent can control their `cloud-agents` fleet natively. Onboarding integrates with Workstream 3 at two points:

1. **Pre-deploy (before the Worker exists):**
   - A user who connects the local stdio MCP server *before* deploying can invoke onboarding tools (`doctor`, `init`, `deploy`) directly over MCP, which delegate to the exact same secret-safe CLI primitives (zero raw secrets in MCP tool inputs or outputs).
   - A user who has not installed MCP yet simply follows `docs/onboarding.md` / `.agents/skills/onboard/SKILL.md` with bash + `cli/cloud-agents.ts`.
2. **Post-deploy wiring (`cloud-agents mcp install [--detect]`):**
   - Because `cloud-agents mcp` reads `~/.config/cloud-agents/config.json` (`0600`) at runtime, client MCP configs hold **zero tokens** and are safe for the local coding agent to write automatically:
     - **Claude Code:** `claude mcp add cloud-agents -- node <repo>/cli/cloud-agents.ts mcp`
     - **Codex:** `[mcp_servers.cloud-agents]` in `~/.codex/config.toml`
     - **Cursor:** `mcpServers["cloud-agents"]` in `~/.cursor/mcp.json`
     - **Antigravity:** `mcpServers["cloud-agents"]` in `~/.gemini/antigravity/mcp_config.json`
     - **Pi:** `clients/pi-roam` plugin reading `~/.config/cloud-agents/config.json`
3. **Clean split between MCP and CLI:**
   - **MCP tools:** Tier 1 smoke test (`agent_start` + wait), daily fleet delegation (`agents_list`, `agent_send`, `agent_transcript`, `diff`, `sessions_sql`), and kicking off the first cloud agent for Day-2 setup.
   - **CLI / paired browser:** Secret entry (`creds key`, `creds github`, `login`, `secrets set`, `slack-config`), device pairing (`pair`), interactive container shell (`shell <id>`), and local runner daemon setup (`runners add --save`, `install-mac-runner.sh`).

---

## 8. Prioritized Implementation Checklist

### Pre-OSS Must-Haves (Ship Before Public Open-Source Release)

| Priority | Item | Files Touched | Impact | Effort |
| --- | --- | --- | --- | --- |
| **P0** | **One-time browser/phone pairing + `__Host-ca_session` cookie + sign-in fallback** (`POST /web-sessions/pair`, `GET /pair`, `POST /auth/session`, `POST /api/logout`, `cloud-agents pair`, `sessions ls/revoke`) | `src/directory.ts`, `src/auth.ts`, `src/index.ts`, `src/web.ts`, `src/sign-in-page.ts`, `cli/cloud-agents.ts`, `SECURITY.md` | **Critical** — unblocks desktop + iPhone UI without custom domain/Access | Medium (~1 day) |
| **P0** | **Secret-safe `doctor --json`, `init`, and `deploy` CLI commands** (preflight before Docker builds, in-process `API_TOKEN`/`PROFILE_KEY` generation, `.secrets.local` in `.gitignore`, Wrangler token refresh after container builds, `KNOWLEDGE_BASE=off` fresh default) | `cli/cloud-agents.ts`, `cli/onboard.ts` (new), `scripts/deploy.sh`, `.gitignore` | **Critical** — prevents 20-min wasted builds, fixes README secret-deletion trap, keeps tokens out of agent transcripts | Medium (~1 day) |
| **P0** | **Fix 0-model footgun & hardcoded `anthropic/claude-opus-5-5` default** (dynamic fallback to first configured model; clear 400 on missing provider; honest `ModelPicker` + Day-0 "Connect a model" card on `/`; demote `Radius` top card) | `src/models.ts`, `src/index.ts`, `web/new-agent.tsx`, `web/model-picker.tsx`, `web/last-choice.ts`, `web/agent-list.tsx`, `web/settings-models.tsx` | **Critical** — non-Anthropic users and first-time web users currently hit immediate errors | Small–Medium (~0.5 day) |
| **P0** | **First-deploy fixes in `scripts/deploy.sh` & validation parity** (skip `origin/main` ancestry check when Worker doesn't exist yet; enforce full `VALID_OWNER` + `RESERVED_OWNERS` check; normalize `https://` in `ACCESS_TEAM_DOMAIN`; add `package.json` `"engines": { "node": ">=26.15.1" }` + `.nvmrc`) | `scripts/deploy.sh`, `src/access.ts`, `package.json`, `.nvmrc` | **High** — stops immediate crashes on fresh accounts, forks, tags, and older Node | Small (~2 hrs) |
| **P1** | **Close CLI secret-leak vectors** (`config --token-file`/`--token-cmd`/TTY prompt; `slack-config` via `readSecretValue`; default `runners add` to `--save`; validate provider IDs in `creds key`; add `cloud-agents models`) | `cli/cloud-agents.ts`, `cli/secrets.ts` | **High** — eliminates accidental token leakage into agent transcripts and shell history | Small (~2–3 hrs) |
| **P1** | **Isolate `dev:offline` from `.env`** (skip `.env` domain/portal validation in `offline/config.ts`; use env vars in README offline CLI snippet; update `.dev.vars.example`) | `cloudflare.config.ts`, `offline/config.ts`, `offline/start.ts`, `.dev.vars.example` | **Medium** — prevents partial `.env` from breaking Tier 0 tryout | Small (~1 hr) |
| **P1** | **Ship onboarding docs & skill** (finalize `docs/onboarding.md`, `.agents/skills/onboard/SKILL.md`, `.claude/skills/onboard` symlink, and Workstream 1 `README.md` Quick Start snippet) | `docs/onboarding.md`, `.agents/skills/onboard/SKILL.md`, `.claude/skills/onboard`, `README.md` | **High** — makes repo immediately agent-onboardable on Day 1 | Small (drafted here) |

### Post-OSS High-Value Fast-Follows

| Priority | Item | Files Touched | Impact | Effort |
| --- | --- | --- | --- | --- |
| **P2** | **Optional / deferred `speech` & `jobs` containers on Tier 1** (`SKIP_OPTIONAL_CONTAINERS=1` or opt-in voice/jobs bindings so first deploy builds only `sandbox`) | `cloudflare.config.ts`, `scripts/images.mjs`, `src/index.ts` | **High** — cuts first-deploy build time & multi-GB push substantially | Medium (~1 day) |
| **P2** | **`cloud-agents mcp install [--detect]`** (auto-register zero-secret local stdio MCP across Claude Code, Codex, Cursor, Antigravity, Pi once Workstream 3 ships) | `cli/mcp-install.ts`, `cli/cloud-agents.ts` | **High** — seamless handoff from onboarding to daily local-agent orchestration | Small–Medium (~0.5 day) |
| **P2** | **Day-0 starter prompts, dismissible setup checklist & generalized `SetUpByAgent`** (one-tap "Help me finish setting up" cloud agent; Cloudflare Access / Slack / Mac Runner presets; active sessions UI in Settings) | `web/onboarding.tsx` (new), `web/set-up-by-agent.tsx`, `web/agent-list.tsx`, `web/new-agent.tsx`, `web/settings.tsx` | **Medium–High** — turns first login into a guided Day-2 setup experience | Medium (~1 day) |
| **P2** | **Stop unnecessary build-time churn & downloads** (pin Chrome version instead of auto-busting `container/chrome-version` every deploy; stop mutating tracked `src/skills.json`; skip 43 MB Sailbox/E2B binary downloads when unused; support `ACCESS=off` in `check-settings.mjs`) | `scripts/prepare-container.mjs`, `scripts/prepare-skills.mjs`, `vite.config.ts`, `scripts/check-settings.mjs` | **Medium** — faster, more reliable repeat deploys | Medium (~1 day) |
| **P3** | **Polish & ergonomics** (`creds github` scope check for `admin:repo_hook`; `install-mac-runner.sh` version-manager PATH support; `slack-app-manifest.yaml` generator command; neutral `FIRST` connectors in `web/connector-directory.tsx`; `dev:offline` deploy banner) | `cli/cloud-agents.ts`, `scripts/install-mac-runner.sh`, `web/connector-directory.tsx`, `web/settings-secrets.tsx`, `offline/start.ts` | **Medium** — removes Day-2 paper cuts | Small (~0.5 day) |
