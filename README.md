# cloud-agents

Durable [Pi](https://pi.dev) agents on Cloudflare Workers, Durable Objects, and Containers. Start agents from a phone, browser, CLI, Slack, or Pi — each keeps running in its own Linux sandbox when your laptop is closed, survives deploys, and wakes on GitHub webhooks, schedules, or Cloudflare Worker errors.

Built in plain TypeScript on `cf 1.0` and the Cloudflare `agents` SDK. Explore the system layout in the [architecture map](docs/architecture.html).

## What it does

- **Durable agents with Linux sandboxes** — per-agent Cloudflare Containers (or optional E2B sandboxes) with automatic `/workspace` backups to R2, headless Chrome desktop streaming, and surviving background commands.
- **Credential isolation via `Egress`** — API keys, OAuth tokens, GitHub credentials, and request secrets live in `Control` and are injected on outbound HTTPS requests outside the sandbox.
- **Mobile-first web UI, CLI, Slack, and Pi plugin** — review approval cards (including email previews and form secrets), watch live desktops, open sandbox web previews on isolated portal domains, query transcripts with SQL, and talk via voice.
- **Connectors & approvals** — MCP connector directory, Google Workspace MCP support, and per-connector access modes (`Read only`, `Asks first`, `Full access`).
- **Paired local runners** — optionally run agents on your own machine over an outbound WebSocket with no inbound ports.

## Try it locally (no Cloudflare account or Docker)

Requires Node `26.15.1` (see [`.node-version`](.node-version)).

```sh
npm ci --ignore-scripts
npm run dev:offline
```

Open `http://localhost:8788`. The offline Worker runs with a stand-in echo model so you can explore the UI, approvals, sharing, schedules, and CLI (`node cli/cloud-agents.ts config http://localhost:8788 offline`) with zero external services.

Run the test suite locally:

```sh
npm run check         # types, lint, formatting
npm test              # unit tests
npm run test:offline  # full Worker + UI integration tests
```

## Minimum paid deployment

### Prerequisites

- A **dedicated Cloudflare account** with [Workers Paid](https://developers.cloudflare.com/workers/platform/pricing/) and [R2](https://developers.cloudflare.com/r2/get-started/) enabled (one primary `cloud-agents` installation per account).
- A signed-in Wrangler CLI (`npx wrangler login`).
- Docker with a Linux `amd64` builder for the initial container image build (sandbox, jobs, and speech images).
- At least one model provider sign-in or API key (for example Anthropic, OpenAI Codex, Google Antigravity, or OpenRouter).

### Deploy

1. Copy `.env.example` to `.env` and fill in `CLOUDFLARE_ACCOUNT_ID` and `CLOUD_AGENTS_OWNER` (do not use `owner` or `admin`).
2. Generate strong random `API_TOKEN` and `PROFILE_KEY` values into a private untracked file (save `PROFILE_KEY` somewhere safe — losing it loses encrypted Chrome profiles):

```sh
cat > .secrets.local <<EOF
API_TOKEN=$(openssl rand -hex 32)
PROFILE_KEY=$(openssl rand -hex 32)
EOF
chmod 600 .secrets.local
npm run deploy -- --secrets-file .secrets.local
rm -f .secrets.local
```

3. Connect the CLI and add a model key:

```sh
node cli/cloud-agents.ts config https://cloud-agents.<your-subdomain>.workers.dev <API_TOKEN>
node cli/cloud-agents.ts creds key anthropic
node cli/cloud-agents.ts start --wait "Say hello and check your environment"
```

4. **Optional browser access on your own domain:** put the Worker behind [Cloudflare Access](https://developers.cloudflare.com/cloudflare-one/access-controls/applications/http-apps/self-hosted-public-app/) and set `CLOUD_AGENTS_DOMAIN`, `ACCESS_TEAM_DOMAIN`, `ACCESS_AUD`, and `ACCESS_EMAILS` in `.env`, then redeploy.
   - Any address in `ACCESS_EMAILS` that is not assigned to a workspace member signs in as the primary admin owner.
   - The `workers.dev` URL intentionally bypasses Cloudflare Access and is protected by `API_TOKEN` alone — always use a random 32-byte token.

See [docs/reference.md](docs/reference.md) for Slack, Portals, Map tiles, E2B, Chrome profiles, Workers Builds releases, and scheduled jobs.

## Estimated Cloudflare cost

Infrastructure cost at published Cloudflare rates (before model API usage, domains, or optional E2B):

| Usage (2 GiB / 12 GB sandboxes, ~0.25 avg vCPU) | Estimated monthly Cloudflare cost |
| ----------------------------------------------- | --------------------------------- |
| Idle (Workers Paid minimum)                     | ~$5.00 / mo                       |
| 30 running sandbox-hours / mo                   | ~$5.45 / mo                       |
| 100 running sandbox-hours / mo                  | ~$8.18 / mo                       |

Sandbox time includes idle keep-alive windows, not just active commands.

## Trust boundaries & limitations

Read [SECURITY.md](SECURITY.md) before connecting credentials or inviting other users:

- **Sandbox isolation vs. delegated authority:** `Egress` keeps raw tokens out of the sandbox, but code running inside a sandbox can still _use_ the credentials injected for that sandbox (such as GitHub or `--host` secrets) and can read `--env` secrets, attached Chrome profiles, Antigravity credentials, and form fields while `type_secret` fills them.
- **Repository setup hooks run code:** starting an agent on a repository runs its `.agents/setup` and `.agents/resume` scripts before the first command. Only attach repositories you trust.
- **Dedicated Cloudflare account:** if you configure a `cloudflare-deploy` token, agents cannot touch `cloud-agents` itself, but they can manage other Workers in the same account. Keep unrelated production Workers in a separate account.
- **Paired runners are not sandboxes:** `runner:<id>` executes directly on your machine as your local user, and `allowedDomains` is not enforced on runners.
- **Sharing to `prompt`:** sharing an agent with `prompt` permission lets that member spend your API keys, use your connected tools/machine, and query your transcripts via `sessions_sql`. Personal-plan models are restricted to the owner; use API keys or org billing for shared prompt agents.
- **Domain allowlists (`allowedDomains`):** restrict only the sandbox container's direct HTTP(S) egress, not runner execution or messages sent to other agents.
- **Container Dockerfiles are build recipes only:** `container/Dockerfile` installs Google Chrome at build time, which may not be redistributed in prebuilt public images. Build images privately or substitute Chromium before redistributing.

## Documentation

- [Full reference & deployment guide](docs/reference.md)
- [Architecture map](docs/architecture.html)
- [Security model & reporting](SECURITY.md)
- [Contributing & local tests](CONTRIBUTING.md)
- [Build and release trust](docs/build-trust.md)
- [Sandbox providers (Cloudflare & E2B)](docs/sandbox-providers.md)
- [State checks & TLA+ specs](specs/README.md)
- [Third-party notices](THIRD-PARTY-NOTICES.md)

## Licence

Original code is licensed under the [MIT License](LICENSE). Third-party libraries, fonts, icons, skills, container recipes, and speech models remain under their own licences — see [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md). `cloud-agents` is an independent project and is not affiliated with Cloudflare, Anthropic, OpenAI, Google, or xAI.
