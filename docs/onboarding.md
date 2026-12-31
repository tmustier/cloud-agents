# Onboarding Guide

This guide takes you — or your local coding agent (Claude Code, Codex, Pi, Cursor, or Antigravity) — from cloning `cloud-agents` to chatting with your first real cloud agent on desktop and phone.

Choose where to start:

- **[Tier 0 — Try locally in 30 seconds](#tier-0-try-locally-in-30-seconds):** no Cloudflare account, no Docker, no API keys.
- **[Tier 1 — Minimum Cloudflare deploy (~5–10 min)](#tier-1-minimum-cloudflare-deploy):** one real cloud deployment with Linux sandboxes, CLI, desktop web UI, and iPhone access — no custom domain or Cloudflare Access needed yet.
- **[Tier 2 — Day-2 upgrades](#tier-2-day-2-upgrades):** GitHub, MCP connectors (Gmail, Linear, Notion, etc.), iPhone Home Screen + push alerts, custom domain + Cloudflare Access, Portals, Slack, paired local runners, E2B/Sailbox, and auto-releases.

---

## Using a coding agent to set this up

Paste this into your coding agent inside the cloned repository:

> Set up `cloud-agents` for me following `docs/onboarding.md`. Start with `node cli/cloud-agents.ts doctor --json`, then walk me through Tier 0 or Tier 1.

The CLI commands below (`doctor`, `init`, `deploy`, `pair`) keep raw tokens and keys inside `0600` local files or browser/TTY prompts so secrets stay out of command output and agent transcripts.

---

## Tier 0: Try locally in 30 seconds

Requires Node `26.15.1` (see [`.node-version`](../.node-version)).

```sh
npm ci --ignore-scripts
npm run dev:offline
```

Open `http://localhost:8788`. The offline Worker runs with a stand-in echo model so you can explore the web UI, approval cards, schedules, sharing, and tool calls without external services.

Try the CLI against the offline server without modifying your saved `~/.config/cloud-agents/config.json`:

```sh
CLOUD_AGENTS_URL=http://localhost:8788 CLOUD_AGENTS_TOKEN=offline \
  node cli/cloud-agents.ts start --wait "Hello from offline mode"
```

When you are ready for real Linux sandboxes and real models, continue to Tier 1.

---

## Tier 1: Minimum Cloudflare deploy

### What you need

1. **A dedicated Cloudflare account** with [Workers Paid](https://developers.cloudflare.com/workers/platform/pricing/) ($5/mo base) and [R2](https://developers.cloudflare.com/r2/get-started/) activated. Using a dedicated account keeps unrelated production Workers isolated if you later grant `cloudflare-deploy`.
2. **Node `26.15.1`** (see [`.node-version`](../.node-version)) and dependencies installed (`npm ci --ignore-scripts`).
3. **Docker with `linux/amd64` support** for building the container images on first deploy.
   - **Apple Silicon with Colima:** start Colima with `--vz-rosetta` and set `docker.features.containerd-snapshotter: false` in `~/.colima/default/colima.yaml` (works around [moby/moby#48214](https://github.com/moby/moby/issues/48214) layer-push drops).
   - **Apple Silicon with Docker Desktop:** if image pushes stall or drop layers, turn off **Use containerd for pulling and storing images** in Docker Desktop settings.
4. **One model provider:** an API key (Anthropic, OpenAI, OpenRouter, xAI, Google) or a supported subscription sign-in (Anthropic, OpenAI Codex, Google Antigravity, xAI).

You do **not** need a custom domain, Cloudflare Access, GitHub token, Slack app, or Portal domain for Tier 1.

### Step 1: Run preflight checks

```sh
node cli/cloud-agents.ts doctor --json
```

`doctor` checks Node, dependencies, Docker `linux/amd64`, Wrangler login, Cloudflare account readiness (Workers Paid, R2 activation, `workers.dev` subdomain), `.env`, and CLI config, and prints direct Cloudflare Dashboard links for anything missing.

If Wrangler is not signed in yet, sign in in your browser:

```sh
npx wrangler login
```

### Step 2: Initialize config and secrets (secret-safe)

Pick an owner handle for `CLOUD_AGENTS_OWNER` (lowercase letters, digits, `.`, `_`, `-`; up to 32 chars; cannot be `owner`, `admin`, `control`, `directory`, `system`, or `default`) and pass your Cloudflare Account ID from `doctor`:

```sh
node cli/cloud-agents.ts init --account <CLOUDFLARE_ACCOUNT_ID> --owner <your-handle>
```

What `init` does without printing any secret bytes to stdout:

- Writes `.env` with `CLOUDFLARE_ACCOUNT_ID`, `CLOUD_AGENTS_OWNER`, and `KNOWLEDGE_BASE=off`.
- Generates random 32-byte `API_TOKEN` and `PROFILE_KEY` values into `.secrets.local` (`0600`, gitignored).
- Saves your Worker URL and `API_TOKEN` into `~/.config/cloud-agents/config.json` (`0600`).

> **Save `PROFILE_KEY` before deploying** if you plan to use saved Chrome profiles later: losing `PROFILE_KEY` makes previously encrypted Chrome profiles unreadable. Copy the `PROFILE_KEY` line from `.secrets.local` into your password manager (or pass `--backup-profile-key ~/path/to/backup` to `init`). `deploy` deletes `.secrets.local` once the Worker upload succeeds.

### Step 3: Deploy the Worker and containers

```sh
node cli/cloud-agents.ts deploy
```

First deploy builds and pushes the `linux/amd64` container images to Cloudflare's registry, uploads `.secrets.local` via `cf deploy --secrets-file`, removes `.secrets.local` on success, and verifies `GET /whoami`. Subsequent code-only deploys skip unchanged container images and finish in under a minute.

### Step 4: Open on desktop and phone

```sh
node cli/cloud-agents.ts pair --open --qr
```

- **Desktop:** opens `https://cloud-agents.<your-subdomain>.workers.dev/pair#<one-time-token>` and taps **Sign in** to store a revocable `HttpOnly` session cookie (`__Host-ca_session`).
- **Phone:** scan the terminal QR code with your phone camera and tap **Sign in**.
- **iPhone Home Screen app (optional):** open the paired page in Safari → **Share** → **Add to Home Screen**. Because iOS Home Screen apps keep a separate cookie jar from Safari, enter the short 8-character backup code printed by `pair` once inside the installed app, then turn on **Notifications** in Settings.

### Step 5: Connect your first model

Connect at least one provider either:

- **In the web UI (easiest):** the Day-0 welcome card on `/` connects Anthropic, OpenAI, Google, or any custom provider via OAuth or API key.
- **In your own terminal:**
  ```sh
  # Using an API key (hidden prompt — keeps the key out of shell history)
  node cli/cloud-agents.ts creds key anthropic

  # Or using a subscription OAuth sign-in
  node cli/cloud-agents.ts login openai-codex
  ```
  Run `node cli/cloud-agents.ts models` to confirm your available models.

### Step 6: Run your first real cloud agent

```sh
node cli/cloud-agents.ts start --wait "Check your sandbox environment and reply in one sentence."
```

You should see the agent boot its Linux sandbox and reply in both your terminal and the web/phone UI.

### Optional: Wire up your local coding agent's MCP server

Register the local MCP server for Claude Code, Codex, Cursor, Antigravity, or Pi so future local sessions can spawn and inspect cloud agents natively (reads `~/.config/cloud-agents/config.json` directly, with no tokens written into editor configs):

```sh
node cli/cloud-agents.ts mcp install --detect
```

---

## Tier 2: Day-2 upgrades

Everything below is optional and can be added whenever you want it. Many upgrades can be driven directly by **your first cloud agent** — start a chat in the web UI and ask:

> *Check what credentials, connectors, and settings I have configured, and walk me through setting up GitHub and my first MCP connector.*

### 1. Connect GitHub (repositories & webhooks)

From a machine signed in to the GitHub CLI (`gh`):

```sh
# Ensure webhook scope is present if you want github_watch notifications
gh auth refresh -s repo,workflow,read:org,admin:repo_hook
node cli/cloud-agents.ts creds github
```

`creds github` reads `gh auth token` directly in-process without printing it. Alternatively, add a token in the web UI under **Settings → Connections → GitHub**.

### 2. Connect apps & MCP servers (Gmail, Calendar, Linear, Notion, etc.)

Open **Settings → Connections** in the web UI (or ask your first cloud agent to connect a service with `connect_account`). For Google Workspace apps that require your own OAuth client, tap **Have an agent set it up** — a cloud agent creates the app on its desktop while `keep_secret` captures the secret and you sign in on its desktop or phone card.

### 3. Upgrade browser auth to a custom domain + Cloudflare Access

Recommended once you want SSO login, a clean hostname, Portals, or additional workspace members:

1. Attach a domain in your Cloudflare account and create a [Cloudflare Access Self-Hosted Application](https://developers.cloudflare.com/cloudflare-one/access-controls/applications/http-apps/self-hosted-public-app/) for it (do **not** put Access in front of `*.workers.dev`, which handles webhooks, CLI, and runners).
2. Add these to `.env` (`ACCESS_TEAM_DOMAIN` is the bare hostname, without `https://`):
   ```sh
   CLOUD_AGENTS_DOMAIN=agents.example.com
   ACCESS_TEAM_DOMAIN=your-team.cloudflareaccess.com
   ACCESS_AUD=<application-aud-tag>
   ACCESS_EMAILS=you@example.com
   ```
3. Redeploy with `node cli/cloud-agents.ts deploy`. Note that setting `ACCESS_TEAM_DOMAIN` + `ACCESS_AUD` immediately disables one-time browser pairing and session cookies, so always set `ACCESS_EMAILS` at the same time before deploying to avoid locking yourself out of the web UI.

### 4. Portals (live previews of web apps built by agents)

Requires `CLOUD_AGENTS_DOMAIN` plus a **second, separate registered domain** (e.g. `my-portals.dev`) in your Cloudflare account with a proxied wildcard DNS record (`AAAA * 100::`). Set `PORTAL_DOMAIN=my-portals.dev` in `.env` and redeploy.

### 5. Slack front end

1. Replace `YOUR-SUBDOMAIN` in [`slack-app-manifest.yaml`](../slack-app-manifest.yaml) with your Cloudflare Workers subdomain and create the Slack app from the manifest.
2. Store the bot token and signing secret via `node cli/cloud-agents.ts slack-config` (hidden TTY prompts or `--value-cmd`) and link your Slack user ID with `node cli/cloud-agents.ts users add <your-handle> --slack <U...>`.

### 6. Paired local runner (run agents on your Mac or Linux box)

```sh
node cli/cloud-agents.ts runners add mac --save
./scripts/install-mac-runner.sh mac ~/projects
```

The runner works from its own copy of the code. Run the script again after pulling to update it.

See [docs/reference.md](reference.md) for E2B/Sailbox sandboxes, Chrome profiles, scheduled jobs, standing instructions, and Cloudflare Workers Builds auto-releases.

---

## Troubleshooting

- **Older Node version / empty output from `cli/cloud-agents.ts`:** Switch to Node `26.15.1` (`fnm use`, `mise use`, or `nvm use` after installing `26.15.1`).
- **Docker push stalls on Apple Silicon:** Disable the containerd image store in Docker Desktop or set `docker.features.containerd-snapshotter: false` in `~/.colima/default/colima.yaml` with `--vz-rosetta`, then re-run `node cli/cloud-agents.ts deploy`.
- **iPhone Home Screen app asks to sign in again:** iOS standalone PWAs do not share Safari's cookies. Run `node cli/cloud-agents.ts pair` and enter the 8-character backup code inside the Home Screen app once.
- **Revoke a paired browser or phone:** Run `node cli/cloud-agents.ts sessions ls` and `node cli/cloud-agents.ts sessions revoke <id>`.
