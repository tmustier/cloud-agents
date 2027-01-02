# cloud-agents

Durable [Pi](https://pi.dev) agents on Cloudflare Workers, Durable Objects, and Containers. Start as many agents as you like from your phone, browser, CLI, Slack, or Pi — each keeps working in its own Linux sandbox when your laptop is shut, survives deploys, and wakes on GitHub webhooks, schedules, or Cloudflare Worker errors.

Built in plain TypeScript on `cf 1.0` and the Cloudflare `agents` SDK.

<p align="center">
  <img src="docs/media/mobile-focus.png" alt="Focus triage in dark mode" width="195" />
  <img src="docs/media/mobile-threads.png" alt="Threads organised by whose move in dark mode" width="195" />
  <img src="docs/media/mobile-question.png" alt="Structured ask_owner question card in dark mode" width="195" />
  <img src="docs/media/mobile-approval.png" alt="Exact-action email approval card in dark mode" width="195" />
</p>

<details>
<summary><strong>Dark-mode mobile walkthrough</strong> (Focus · Threads · Questions · Live Plan · Email Approval · Map · New Agent)</summary>
<p align="center">
  <img src="docs/media/demo-dark.gif" alt="Dark-mode mobile walkthrough of cloud-agents" width="320" />
</p>
</details>

> **Note on mobile vs. desktop:** `cloud-agents` has been built and used almost exclusively on mobile (as an installed iPhone Home Screen web app). The desktop browser layout works, though the author hasn't really used it yet — mobile is where the ergonomics and polish have been battle-tested.

## Design choices

**Self-hosted on your own Cloudflare account.** Your transcripts, sign-ins, secrets, sandboxes, and bills live in an account you control, with no vendor plan or seat limit between you and your agents. _Trade-off:_ you deploy and upgrade the Worker yourself, bring your own model subscriptions or API keys, and pair devices via one-time links (`cloud-agents pair`) for immediate web & phone PWA access without a custom domain—or put Cloudflare Access in front of a custom domain as an optional hardening gate.

**Each agent's state lives apart from its machine.** Every agent is a SQLite-backed Durable Object holding its transcript, queues, approvals, schedules, and watches, while its Linux sandbox is disposable compute backed by R2 workspace snapshots. Sandboxes sleep after a minute of inactivity, resize automatically as memory or disk usage grows, and recover cleanly if replaced; deploys defer updates for busy agents for up to an hour so releases rarely interrupt running work or shell commands. _Trade-off:_ files outside `/workspace` do not survive a container replacement, and waking a cold sandbox adds startup latency unless fast-start snapshots or memory-preserving pause are enabled.

**Credentials stay outside the sandbox by default.** Model sign-ins, GitHub tokens, OAuth grants, and `--host` API secrets live in a per-owner `Control` Durable Object; a stateless `Egress` proxy injects them on matching outbound HTTPS requests outside the container. For web forms and payment cards, `type_secret` fills fields directly in the sandbox's Chrome and redacts the value from subsequent tool output, and `keep_secret` captures newly created website secrets the same way. _Trade-off:_ this keeps secrets out of transcripts, model context, and backups, though software inside the sandbox can still use the permissions `Egress` grants; `--env` secrets, saved Chrome profiles, and sandbox-hosted CLIs enter the sandbox explicitly when a tool requires them.

**No lock-in to one model, sandbox, or computer.** The same agent loop speaks to multiple model providers (subscriptions, API keys, custom OpenAI/Anthropic-compatible endpoints, and sandbox-hosted CLIs over ACP), runs on pluggable sandbox providers (Cloudflare Containers, E2B, Sailbox) behind one machine and tunnelled-egress contract, and can target a paired Mac or Linux machine over an outbound WebSocket—or route a sandbox browser's unmodified TLS traffic through that home machine. _Trade-off:_ sandbox features differ across providers (desktop streaming, Chrome profiles, Portals, paired-runner routing, and Antigravity remain Cloudflare-only, while built-in skills work across all three), so the UI surfaces those limits upfront rather than hiding them.

**Few nouns, uniform agents, and a transparent front door.** The system is built around five nouns: agent, project, schedule, watch, and portal. There is no separate "manager" or "bot" type—any agent can inspect the fleet, spawn children, read their transcripts, and steer them. When you have several things on your mind at once, **Choose for me** splits a written or spoken note across existing or new threads in your own words, then shows a **Just sent** strip to move or undo any split. _Trade-off:_ multi-agent coordination uses plain parent/child trees and explicit prompts rather than a fixed workflow graph.

**Organised around whose move it is—not pull requests.** Agents handle code, operations, and personal errands alike, so nothing assumes a Git branch or pull request. Every surface shares the same state model (_Needs you_, _Working_, _Ready_, _Waiting_, _Later_, _Done_). **Focus** steps through open asks one card at a time; finished turns fold down to a one-sentence result and a proof strip (_Chose for you_, _Checked_, _Not checked_, _Left open_); and silent wake-ups that answer `NO_REPLY` never create an unread badge. _Trade-off:_ the best ergonomics rely on agents raising typed asks (`ask_owner`), native mobile views (`ui`), or sandboxed inline HTML pages rather than burying choices in prose.

**Home Screen web app first, with live voice and Slack for reach.** The main interface is an installable mobile-first web app with server-booted data, safe-area and keyboard handling, swipe gestures, and touch-sized cards, paired with Slack for threads and fallback alerts, a CLI, and a Pi Roam plugin for local editor/terminal sessions. Live voice runs on CPU in a dedicated speech container (VAD, speech-to-text, and streaming text-to-speech with barge-in) so any model can hold a spoken conversation, alongside browser dictation and real-time voice calls. _Trade-off:_ a web app cannot provide native OS lock-screen Live Activities, actionable push-notification buttons, or background calls with the screen locked.

**Exact-action approvals and cheap standing work.** Outbound connector tools default to read-free, ask-before-write. The approval card _is_ the approval—showing the exact email or payload with inline editing and undo—so agents call the gated tool directly instead of asking twice. Recurring schedules run a bash script first and wake the model only on stdout or failure; pure scripts run as agentless scheduled jobs, and GitHub or Cloudflare webhooks wake agents without polling. _Trade-off:_ autonomy is tuned per connection and through explicit rules (`src/agent-rules.ts`) rather than a central policy engine.

**Queryable transcripts and layered automated verification.** Every transcript, tool duration, API-equivalent cost, agent feedback report, sandbox sizing sample, and optional page-telemetry event is indexed in an owner-scoped SQLite Durable Object (`cloud-agents sql` / `sessions_sql`). Concurrency and UI behaviour are checked with TLA+ finite models, property-based tests, an offline Worker with a stand-in model, automated touch-UI fuzzing, late-response layout tests, and cloud iPhone simulator checks. _Trade-off:_ keeping specs, property suites, and UI rules in sync adds maintenance work alongside every feature.

## How it works

```mermaid
flowchart LR
  subgraph Entry["Interfaces & Triggers"]
    PWA["Web PWA & Focus<br/>Mobile-first UI, Live Desktop, Voice"]
    CLI["CLI & Pi Roam<br/>Bearer token API"]
    Slack["Slack App<br/>Threads & Approval Cards"]
    Hooks["Webhooks<br/>GitHub & CF Worker Failures"]
    Portals["Portals Domain<br/>Isolated Sandbox Web Previews"]
  end

  subgraph Edge["Cloudflare Worker Edge"]
    Router["Stateless Worker Router<br/>Access / Bearer / HMAC Auth<br/>/model-proxy for test copies"]
  end

  subgraph DOs["Durable Objects (SQLite)"]
    Dir["Directory DO<br/>Users, Token Hashes, Routing"]
    Ctrl["Control DO (per owner)<br/>Credentials, Fleet, Approvals, Snapshots"]
    Sess["Sessions DO (per owner)<br/>SQL Transcripts & Telemetry"]
    Agent["Agent DO (per agent)<br/>PiHarness, Signals, Schedules"]
    RunnerDO["Runner DO<br/>WS Bridge & Epoch Fence"]
    JobDO["Job DO<br/>Scheduled Container Runs"]
    SpeechDO["Speech DO<br/>Live Voice Rooms"]
  end

  subgraph Exec["Execution Environments"]
    CFSandbox["Cloudflare Sandbox Container<br/>Linux, Chrome Desktop, KB, Antigravity"]
    RemoteVM["E2B / Sailbox VMs<br/>Memory-Preserving Pause"]
    LocalRunner["Paired Local Runner<br/>Outbound WSS, No Inbound Ports"]
    JobsCont["Jobs Container<br/>Headless Cron & KB Packing"]
    SpeechCont["Speech Container<br/>Silero VAD + Parakeet + Supertonic"]
  end

  subgraph Out["Egress Proxy, Storage & External APIs"]
    Egress["Stateless Egress & JobEgress<br/>Domain Allowlist & Credential Injection"]
    Storage["Cloudflare Storage & AI<br/>R2 Files/Backups/Profiles/KB<br/>Workers AI & Media"]
    Ext["External Services<br/>LLMs, GitHub, 160+ MCP APIs, Gmail"]
  end

  PWA --> Router
  CLI --> Router
  Slack --> Router
  Hooks --> Router
  Portals --> Router

  Router --> Dir
  Router --> Ctrl
  Router --> Sess
  Router --> Agent
  Router --> RunnerDO
  Router --> JobDO
  Router --> SpeechDO

  Ctrl <--> Agent
  Agent -.->|"transcript sync"| Sess
  Agent --> CFSandbox
  Agent -->|"via Egress guestTunnel"| RemoteVM
  Agent --> RunnerDO
  RunnerDO <-->|"outbound WSS"| LocalRunner
  JobDO --> JobsCont
  SpeechDO --> SpeechCont

  CFSandbox -.->|"all HTTP/HTTPS"| Egress
  RemoteVM -.->|"guest proxy tunnel"| Egress
  JobsCont -.->|"all HTTPS"| Egress
  Agent -->|"MCP calls"| Egress
  Egress <-->|"read secrets / log"| Ctrl
  Egress --> Ext

  Agent <--> Storage
  Sess -.->|"monthly archive"| Storage
  JobDO --> Storage
  Router --> Storage
```

Read the high-level human walkthrough in **[docs/guide/](docs/guide/README.md)** (architecture, sandboxes, credentials/egress, interfaces/voice, and connectors/approvals). For an interactive statechart viewer you can open locally in a browser, see [docs/architecture.html](docs/architecture.html).

## Getting started

### Tier 0 — Try locally in 30 seconds (no Cloudflare account or Docker)

Requires Node `26.15.1` (pinned in [`.node-version`](.node-version)).

```sh
npm ci --ignore-scripts
npm run dev:offline
```

Open `http://localhost:8788`. The offline Worker uses a stand-in echo model so you can explore the web app, Focus triage, approval cards, schedules, sharing, and tool calls with zero external services. Real sandboxes, Workers AI dictation, the live-voice speech container, and live OAuth callbacks are stubbed offline.

Try the CLI against the offline server without touching `~/.config/cloud-agents/config.json`:

```sh
CLOUD_AGENTS_URL=http://localhost:8788 CLOUD_AGENTS_TOKEN=offline \
  node cli/cloud-agents.ts start --wait "Hello from offline mode"
```

Run the local checks and test suites:

```sh
npm run check         # types, lint, formatting
npm test              # unit tests
npm run test:offline  # full Worker + UI integration tests
```

### Tier 1 — Agent-driven setup & local MCP control _(recommended)_

Clone the repository and paste this into your coding agent (Claude Code, Codex, Pi, Cursor, or Antigravity):

> Set up `cloud-agents` for me following `docs/onboarding.md`. Start with `node cli/cloud-agents.ts doctor --json`, then walk me through Tier 0 or Tier 1.

The guided flow runs `doctor --json` → `init` → `deploy` → `pair --open --qr` → Day-0 model sign-in → `start --wait`, keeping raw tokens inside `0600` files or browser/TTY prompts so secrets never appear in agent transcripts, and pairing both desktop and phone without needing a custom domain or Cloudflare Access upfront.

To let your local coding agent control your fleet (or onboard new deployments) directly over MCP — reading `~/.config/cloud-agents/config.json` without writing tokens into editor configs — run:

```sh
# Auto-configure detected local clients (Claude Code, Codex, Cursor, Pi, Antigravity)
node cli/cloud-agents.ts mcp install --detect

# Or register directly in Claude Code
claude mcp add --transport stdio cloud-agents -- node /path/to/cloud-agents/cli/cloud-agents.ts mcp
```

Remote MCP clients can also connect directly to `POST https://<your-worker>/mcp` with `Authorization: Bearer <API_TOKEN>` (Streamable HTTP, Bearer-only auth). See [docs/mcp-design.md](docs/mcp-design.md) for the full tool, resource, and prompt reference.

### Manual Cloudflare deployment

#### Prerequisites

- A **dedicated Cloudflare account** with [Workers Paid](https://developers.cloudflare.com/workers/platform/pricing/) and [R2](https://developers.cloudflare.com/r2/get-started/) enabled (one primary `cloud-agents` installation per account).
- A signed-in Wrangler CLI (`npx wrangler login`).
- Docker with a Linux `amd64` builder for the initial container image build (sandbox, jobs, and speech images — note that `container-speech` downloads speech model weights at build time).
- At least one model provider sign-in or API key (for example Anthropic, OpenAI Codex, Google Antigravity, xAI, OpenRouter, or a custom OpenAI/Anthropic-compatible endpoint).

#### Deploy

1. Run preflight checks (`node cli/cloud-agents.ts doctor`), then initialize `.env`, `0600` `.secrets.local`, and `~/.config/cloud-agents/config.json` without printing secret bytes:

```sh
node cli/cloud-agents.ts init --account <CLOUDFLARE_ACCOUNT_ID> --owner <your-handle>
# Back up PROFILE_KEY from .secrets.local into your password manager before deploying
node cli/cloud-agents.ts deploy
```

2. Pair your desktop browser and phone (prints a one-time link, 8-char backup code for iPhone Home Screen PWAs, and QR code), then connect your first model in the Day-0 card (or via `creds key` / `login`):

```sh
node cli/cloud-agents.ts pair --open --qr
node cli/cloud-agents.ts start --wait "Say hello and check your environment"
```

3. **Optional custom domain + Cloudflare Access:** when you are ready to put the web UI on your own domain behind [Cloudflare Access](https://developers.cloudflare.com/cloudflare-one/access-controls/applications/http-apps/self-hosted-public-app/), set `CLOUD_AGENTS_DOMAIN`, `ACCESS_TEAM_DOMAIN`, `ACCESS_AUD`, and `ACCESS_EMAILS` in `.env` and redeploy. Once Access is configured, one-time pairing cookies are automatically disabled so Access is the sole web gate.
   - Any address in `ACCESS_EMAILS` that is not assigned to a workspace member signs in as the primary admin owner.
   - The `workers.dev` API endpoints accept `API_TOKEN` directly — always use a random 32-byte token (generated automatically by `init`).

See [docs/reference.md](docs/reference.md) for optional add-ons: Slack, Portals, Map tiles, E2B and Sailbox sandboxes, Chrome profiles, Workers Builds releases, and scheduled jobs.

## Estimated Cloudflare cost

Infrastructure cost at published Cloudflare rates (before model API usage, domains, or optional E2B / Sailbox):

| Usage (2 GiB / 12 GB sandboxes, ~0.25 avg vCPU) | Estimated monthly Cloudflare cost |
| ----------------------------------------------- | --------------------------------- |
| Idle (Workers Paid minimum)                     | ~$5.00 / mo                       |
| 30 running sandbox-hours / mo                   | ~$5.45 / mo                       |
| 100 running sandbox-hours / mo                  | ~$8.18 / mo                       |

Sandbox time includes idle keep-alive windows, not just active commands. Live voice (`container-speech`) runs a `standard-2` container while active with a 15-minute idle timeout.

## Trust boundaries & limitations

Read [SECURITY.md](SECURITY.md) and [docs/guide/credentials-and-egress.md](docs/guide/credentials-and-egress.md) before connecting credentials or inviting other users:

- **Sandbox isolation vs. delegated authority:** `Egress` keeps raw tokens out of the sandbox, but code running inside a sandbox can still _use_ credentials injected for that sandbox (such as GitHub or `--host` secrets) and can read `--env` secrets, attached Chrome profiles, Antigravity sign-in files, and form fields while `type_secret` fills them.
- **Repository setup hooks run code:** starting an agent on a repository runs its `.agents/setup` and `.agents/resume` scripts before the first command. Only attach repositories you trust.
- **Dedicated Cloudflare account:** if you configure a `cloudflare-deploy` token, agents cannot touch `cloud-agents` itself, but they can manage other Workers in the same account. Keep unrelated production Workers in a separate account.
- **Paired runners are not sandboxes:** `runner:<id>` executes directly on your machine as your local OS user, and `allowedDomains` is not enforced on runners.
- **Sharing to `prompt`:** sharing an agent with `prompt` permission lets that member spend your API keys or model subscriptions, use your connected tools/machine, and query your transcripts via `sessions_sql`.
- **Domain allowlists (`allowedDomains`):** restrict only the sandbox container's direct HTTP(S) egress, not runner execution or messages sent to other agents.
- **Container Dockerfiles are build recipes only:** `container/Dockerfile` installs Google Chrome at build time, which may not be redistributed in prebuilt public images. Build images privately or substitute Chromium before redistributing.

## Documentation

- **[Onboarding Guide](docs/onboarding.md)** — Tier 0 local tryout, Tier 1 agent-driven setup, and Tier 2 Day-2 upgrades (design & audit in [docs/onboarding-design.md](docs/onboarding-design.md))
- **[Local & Remote MCP Design](docs/mcp-design.md)** — controlling and onboarding `cloud-agents` from Claude Code, Codex, Cursor, Pi, Antigravity, or remote MCP clients
- **[Human Guide](docs/guide/README.md)** — high-level boxes-and-lines walkthrough (architecture, sandboxes, credentials/egress, interfaces/voice, connectors/approvals)
- **[Full Reference & Deployment Guide](docs/reference.md)** — CLI commands, environment variables, optional integrations, Workers Builds releases, and test copies
- **[Interactive Architecture Map](docs/architecture.html)** — standalone HTML/SVG explorer (open locally in a browser)
- **[Security Policy & Trust Model](SECURITY.md)** — boundaries, non-boundaries, and vulnerability reporting
- **[Contributing & Local Tests](CONTRIBUTING.md)** — prerequisites, checks, and test suites
- **[Behavioral Product Description](docs/product-description/README.md)** — outside-in specifications of each screen and interface
- **[Features](docs/features.md)** — what agents can do as a list each deployment chooses, and how to add your own
- **[Habits](docs/habits.md)** — how agents see how you use the page, and how a deployment fits the page to one person
- **[Sandbox Providers](docs/sandbox-providers.md)** — Cloudflare Containers, E2B, and Sailbox comparison and machine contract
- **[Build & Release Trust](docs/build-trust.md)** — dependency lockfiles, container digests, and release controls
- **[State Checks & TLA+ Specs](specs/README.md)** — formal models (`SandboxLifecycle`, `AgentOrchestration`, `ApprovalLifecycle`, `ScheduleLifecycle`) and concurrency checks
- **[Third-Party Notices](THIRD-PARTY-NOTICES.md)** — full licences, copyrights, and trademark notices

## Agent traces

500 scrubbed execution traces from building `cloud-agents` itself are published on Hugging Face at **[thomasmustier/cloud-agents-traces](https://huggingface.co/datasets/thomasmustier/cloud-agents-traces)** (MIT, Pi Session v3 JSONL with parent/child agent lineage). They were triaged and surgically redacted with **[scrub-traces](https://github.com/tmustier/scrub-traces)**.

## Acknowledgments

`cloud-agents` stands on a lot of great open-source work and ideas from across the agent ecosystem. Full copyright and licence notices are in [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md).

### Open-source code, libraries & tools

- **[Pi](https://github.com/earendil-works/pi) & [Elanor](https://github.com/earendil-works/elanor)** by [Earendil](https://earendil.com) and [Mario Zechner](https://github.com/badlogic) — the durable agent runtime (`@earendil-works/pi-*`, `chord`), Pi Roam plugin host, design tokens, UI components, icons, and Niphra fonts.
- **[pi-roam-voice](https://github.com/badlogic/pi-roam-voice)** and **[pi-roam-computer-use](https://github.com/badlogic/pi-roam-computer-use)** by [Mario Zechner](https://github.com/badlogic) — browser voice room/barge-in logic, the `pi-speech` server (powered by [Supertonic 3](https://huggingface.co/Supertone/supertonic-3), NVIDIA [Parakeet TDT 0.6B v3](https://huggingface.co/nvidia/parakeet-tdt-0.6b-v3) via [handy-computer/transcribe.cpp](https://github.com/handy-computer/transcribe.cpp), and [Silero VAD](https://github.com/snakers4/silero-vad)), and remote-desktop touch/zoom gestures.
- **[howaboua-agent-stuff](https://github.com/IgorWarzocha/howaboua-agent-stuff)** by [Igor Warzocha](https://github.com/IgorWarzocha) — OpenAI Codex Live duplex voice call handling and native Codex audio input patterns.
- **[T3 Code](https://github.com/pingdotgg/t3code)** by [Theo Browne](https://github.com/t3dotgg) and the T3 Tools team — how to run Google's Antigravity CLI over ACP well: telling a failed turn from an answer, reading when limits reset, starting stuck sessions anew, slash commands in quoted text, and showing the CLI's checklist as a plan.
- **[Waymote](https://github.com/rockorager/waymote)** by [Tim Culverhouse](https://github.com/rockorager), **[labwc](https://github.com/labwc/labwc)**, **[wlroots](https://gitlab.freedesktop.org/wlroots/wlroots)**, **[cua-driver](https://github.com/trycua/cua)**, and **[agent-browser](https://github.com/vercel-labs/agent-browser)** (Vercel Labs) — the sandbox Wayland desktop streaming and browser/GUI automation stack.
- **[Cloudflare `agents` SDK](https://github.com/cloudflare/agents)** and **`cf`** — Durable Objects, Containers, and Workers plumbing.
- **[integrations.sh](https://github.com/UsefulSoftwareCo/integrations)** by [Rhys Sullivan](https://github.com/UsefulSoftwareCo) — the MIT-licensed MCP connector directory data.
- **[Anthropic Skills](https://github.com/anthropics/skills)** (`docx`, `pdf`, `xlsx`), **[unslop](https://github.com/mshumer/unslop)** by Matt Shumer, **[Lobe Icons](https://github.com/lobehub/lobe-icons)**, and **[Google Material Symbols](https://github.com/google/material-design-icons)**.
- **[Bombadil](https://github.com/antithesishq/bombadil)** (Antithesis), **[everystate](https://github.com/mattzcarey/everystate)** (Matt Carey), **[fast-check](https://github.com/dubzzz/fast-check)**, **[Limrun](https://limrun.com)**, and **[Revyl](https://revyl.com)** — property-based UI exploration, TLA+ state-machine checking, and cloud iOS simulator testing.
- **[E2B](https://github.com/e2b-dev/E2B)** and **[Sailbox](https://sailresearch.com)** — optional remote sandbox providers alongside Cloudflare Containers.

### Design, product & methodology inspirations

- **[Sven Schnieders](https://github.com/svensvx)** ([`pi-roam-modern-design`](https://github.com/svensvx/pi-roam-modern-design), [`pi-roam-plugins`](https://github.com/svensvx/pi-roam-plugins)) — inspiration for the calmer single-line agent list, lettered/numbered interactive question cards with Skip, and live ticked-off agent plans.
- **[Steve Ruiz](https://gist.github.com/steveruizok/83ae5c53f2784ebf8f5fe0a3fb94480f)** — the outside-in `product-description` specification and bug-triage method used under `docs/product-description/`.
- **[Rex](https://www.superlogical.com/rex)** by **[Superlogical](https://www.superlogical.com)** — inspiration for the launch-screen punch-through reveal when opening directly onto a page with no cloud home.
- **Amp**, **Capy**, **Grok Bot**, **Linear**, **Superhuman**, and **Things** — inspiration across single-decision Focus triage, concise turn summaries, keyboard-first inbox flows, snoozing ("Later"), and cloud-agent workflows.
- **Dex Horthy, Vaibhav Gupta & Oskar Wickström** (property-based UI testing with Bombadil) and **Gregg Berry** (structured agent self-reporting for bugs and missing capabilities).

## License

Original code is licensed under the [MIT License](LICENSE). Third-party libraries, fonts, icons, skills, container recipes, and speech models remain under their own licences — see [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md). `cloud-agents` is an independent project and is not affiliated with Cloudflare, Anthropic, OpenAI, Google, or xAI.
