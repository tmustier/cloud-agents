---
name: onboard
description: Set up cloud-agents for a user across Tier 0 (local offline tryout), Tier 1 (minimal Cloudflare deployment with desktop and phone access), and Tier 2 (Day-2 upgrades including GitHub, connectors, Cloudflare Access, and local MCP wiring).
---

# Onboard `cloud-agents`

Guide the user from a fresh clone of `cloud-agents` to a working deployment with minimal interruptions and without exposing secrets in command arguments or transcripts. Full details and troubleshooting live in [`docs/onboarding.md`](../../../docs/onboarding.md).

## How the tiers work

- **Tier 0 (30 seconds, zero accounts, zero Docker):** `npm ci --ignore-scripts && npm run dev:offline` serves the UI at `http://localhost:8788` with an echo model. Use `CLOUD_AGENTS_URL=http://localhost:8788 CLOUD_AGENTS_TOKEN=offline` for CLI tests so `~/.config/cloud-agents/config.json` is left untouched.
- **Tier 1 (~5–10 minutes, minimal real deploy):** Requires Node `26.15.1`, a dedicated Cloudflare account with Workers Paid + R2 enabled, Docker (`linux/amd64`), and one model provider. Gives a live Worker, Linux sandboxes, CLI, and desktop/phone web access via one-time pairing — no custom domain or Cloudflare Access needed yet.
- **Tier 2 (Day-2, optional):** GitHub, MCP connectors, iPhone Home Screen PWA + push notifications, custom domain + Cloudflare Access, Portals, Slack, paired local runners, E2B/Sailbox, and Workers Builds. Once Tier 1 is live, the user's first cloud agent itself can handle many Day-2 setups (connectors, secrets, Google OAuth apps) using `connect_account`, `keep_secret`, `ask_owner`, and its Chrome desktop.

## Step 1: Inspect the machine

Run the read-only preflight check first:

```sh
node cli/cloud-agents.ts doctor --json
```

If `node` is older than `26.15.1` (see `.node-version`), help the user switch to Node `26.15.1` before running repo scripts (older Node versions fail on native TypeScript execution or exit silently on `import.meta.main`). Install dependencies with `npm ci --ignore-scripts` if `node_modules` is missing.

Ask whether the user wants **Tier 0 (local offline tryout)** or **Tier 1 (Cloudflare deploy)**. For Tier 0, start `npm run dev:offline` and stop there until they ask to deploy.

## Step 2: Batch human inputs for Tier 1

Review the `doctor --json` output and ask the user for everything missing in **one concise message**:

1. **Cloudflare sign-in & account prerequisites:** if Wrangler is not signed in, ask them to run `npx wrangler login`. If Workers Paid, R2 activation, or a `workers.dev` subdomain is missing, give them the exact dashboard links from `doctor`. If Docker's containerd snapshotter warning appears on Apple Silicon, share the Colima/Docker Desktop setting before starting a slow build.
2. **Two choices:**
   - Which Cloudflare account ID to use (if Wrangler shows more than one).
   - Desired `CLOUD_AGENTS_OWNER` handle (lowercase `[a-z0-9._-]`, max 32 chars, excluding `owner`, `admin`, `control`, `directory`, `system`, `default`).

## Step 3: Initialize and deploy without exposing secrets

`init` and `deploy` keep `API_TOKEN` and `PROFILE_KEY` inside `0600` local files rather than stdout or command arguments:

```sh
node cli/cloud-agents.ts init --account <CLOUDFLARE_ACCOUNT_ID> --owner <handle>
```

Before running `deploy`, remind the user that `PROFILE_KEY` in `.secrets.local` encrypts saved Chrome profiles and will be deleted after a successful deploy — offer them a moment to copy `PROFILE_KEY` from `.secrets.local` into their password manager (or pass `--backup-profile-key <path>` to `init`).

Then deploy and verify:

```sh
node cli/cloud-agents.ts deploy
```

First deploy builds and pushes `linux/amd64` container images (expect 15–45 minutes on Apple Silicon). If an ambient `CLOUDFLARE_API_TOKEN` in the shell is overriding Wrangler's login, unset it before deploying.

## Step 4: Pair desktop/phone and connect the first model

Combine the second human handoff into one short step:

1. **Pair browser & phone:** run `node cli/cloud-agents.ts pair --open --qr` (or have the user run it in their terminal so the QR code renders cleanly to their TTY). Note that an iPhone Home Screen PWA has a separate cookie jar from Safari and uses the 8-character backup code printed by `pair`.
2. **Connect Model #1:** have the user connect their chosen provider directly in the paired web UI's Day-0 card (OAuth or API key), or run `node cli/cloud-agents.ts creds key <provider>` / `node cli/cloud-agents.ts login <provider>` in their own terminal so raw API keys stay out of chat transcripts.

## Step 5: Verify, wire MCP, and hand off to Day 2

1. Confirm at least one model is configured with `node cli/cloud-agents.ts models`.
2. Run a quick live smoke test:
   ```sh
   node cli/cloud-agents.ts start --wait "Check your sandbox environment and reply in one sentence."
   ```
3. If the user wants their local coding agent to control `cloud-agents` directly in future sessions (and Workstream 3's MCP server is installed), run `node cli/cloud-agents.ts mcp install --detect` (writes zero tokens; reads `~/.config/cloud-agents/config.json`).
4. Offer optional Day-2 upgrades:
   - **GitHub (safe to run locally):** `node cli/cloud-agents.ts creds github` (suggest `gh auth refresh -s repo,workflow,read:org,admin:repo_hook` first if they want `github_watch`).
   - **Connectors & secrets (great for their first cloud agent):** suggest opening the web/phone app and asking their first cloud agent to help connect apps like Gmail, Calendar, Linear, or Notion.
   - **Custom domain + Cloudflare Access, Portals, Slack, Mac Runner:** point to Tier 2 in `docs/onboarding.md`.
