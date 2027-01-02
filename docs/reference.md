# cloud-agents reference

Detailed configuration, features, local development, testing, and deployment guide. For the overview, quick start, cost estimates, and trust boundaries, see [README.md](../README.md).

## The parts

| Part                                               | Where                                                                         |
| -------------------------------------------------- | ----------------------------------------------------------------------------- |
| An agent: a Durable Object running pi-durable      | `src/agent.ts`                                                                |
| Its sandbox container                              | `src/sandbox.ts`, `container/`                                                |
| Each owner's credentials, agents and settings      | `Control`, `src/control.ts`                                                   |
| Users, tokens, Slack routing                       | `Directory`, `src/directory.ts`                                               |
| Every request out of a sandbox; adds credentials   | `Egress`, `src/egress.ts`                                                     |
| A paired Mac or other machine instead of a sandbox | `src/runner.ts`, `cli/runner.ts`                                              |
| Scheduled jobs in containers of their own          | `src/job.ts`, `src/job-spec.ts`, `container-jobs/`                            |
| The page for phones and browsers                   | `web/`, `src/web.ts`                                                          |
| Slack                                              | `src/slack.ts`, `slack-app-manifest.yaml`                                     |
| What agents can do, as a list a deployment chooses  | `src/features/` ([Features](features.md))                                     |
| Pi sessions on the Worker, and the Pi Roam plugins | `src/pi-session/`, `clients/pi-roam` ([README](../clients/pi-roam/README.md)) |
| What the Worker, its page and the plugins share    | `clients/pi-roam/shared/`                                                     |
| The command line                                   | `cli/cloud-agents.ts`                                                         |
| Races, recovery and TLA+ models                    | [State checks](../specs/README.md)                                            |

`Control` stores sign-ins. `Egress` adds credentials to eligible requests outside the sandbox. Software in the sandbox can still use those permissions. Antigravity runs signed in inside its sandbox; environment secrets and approved form values also enter the sandbox. See [Secrets](#secrets), [build and release security](build-trust.md), [SECURITY.md](../SECURITY.md), and the [architecture map](architecture.html).

## Use it

```sh
npm ci --ignore-scripts
node cli/cloud-agents.ts config https://cloud-agents.<your-subdomain>.workers.dev --token-stdin
node cli/cloud-agents.ts start --wait "Clone <owner>/<repo> and count its files"
node cli/cloud-agents.ts ls
node cli/cloud-agents.ts --help        # every command
```

The examples below call it `cloud-agents`. The default model is in `DEFAULT_MODEL` in `src/models.ts`; `--model provider/model` picks another.

On the page, choose speed next to the thinking level when starting an agent or in its chat. **Fast** requests priority on Codex models or the Fast beta on Claude Opus 4.6. **Ultrafast** is available on GPT-6 Astra, 6.1 Sol, 6.2 Astra and 6.2 Sol. Choose **Standard** to stop requesting acceleration. Access and usage rates depend on your plan; the cost estimate may not reflect the higher rate.

On GPT-6.3 Astra, pick **persistent** instead of a thinking level to work towards a verified result with a rolling 24-hour budget. It can use much more quota. Pick any ordinary level to turn it off. Persistent is per agent and works with Fast. Changes apply from the next request.

```sh
cloud-agents start --model openai-codex/gpt-6.3-astra --thinking persistent --speed fast "…"
cloud-agents start --model openai-codex/gpt-6.2-sol --speed ultrafast "…"
```

### Voice

On the page, tap the microphone, speak and tap **Finish**. With **GPT-6.3 Astra** on OpenAI Codex, the recording becomes a WAV attachment. Send it alone or with text. Astra receives the sound itself and can use `read_audio` to listen to files on its machine. The usual 25 MB upload limit allows about eight and a half minutes.

With other models, the browser sends short phrases to Whisper on Cloudflare Workers AI while you speak. A live transcript appears above the draft. **Finish** puts it in the message box to edit before sending. **Cancel** drops the preview without changing your draft. If live transcription is unavailable, the browser transcribes the whole recording on Finish. The agent gets only the text. Dictation needs the live Workers AI binding (not included on test copies or offline). Use the speaker under an answer to hear it read by your browser, if your device has a speech voice.

In a chat, tap the phone button to start **live voice** directly with the agent (powered by `pi-speech` in the `Speech` container: Silero VAD + Parakeet STT + Supertonic 3 TTS, running on CPU with barge-in and streaming sentence-by-sentence speech for any model). Saying "stop" cancels speech and stops the agent. Pick your voice, language, speed and pause under Settings → Voice. Note that Supertonic 3 uses the BigScience Open RAIL-M licence; see [`container-speech/THIRD-PARTY-NOTICES.md`](../container-speech/THIRD-PARTY-NOTICES.md).

With **Choose for me** as its project, **New thread** takes several things at once, written or spoken, and sends each in your own words to the thread it is about, or to a new one when unsure. The model you picked does the sorting; with an Antigravity model, which can only run as an agent, your default among the other models you are signed in to does. The list then starts with **Just sent**, where **Change** moves one to another thread, starts a new one with it, or takes it back. A question about your threads is answered there. Pulling the **+** aside and talking works the same way while the list shows all projects.

Press and hold the phone button in a chat (or tap it on **New thread**) to start a two-way call with **Codex Live** using your OpenAI Codex sign-in instead. Calls use WebRTC and need microphone permission and access to Codex Live on your plan.

### Credentials

Sign in to model providers or add API keys under **Settings → Models**, or via `cloud-agents login <provider>` / `cloud-agents creds key <name>`. Store a GitHub token under **Settings → Connections**, or with `cloud-agents creds github`. Prefer a fine-grained GitHub token scoped to selected repositories over a broad classic token.

A Google AI plan works through Antigravity: sign in under Models, then pick an `antigravity/…` model. Such an agent runs Google's own `agy` CLI in the sandbox with our tools; [`docs/antigravity/README.md`](antigravity/README.md) explains how. Its sign-in file is in the sandbox while it runs, so software inside the sandbox can read it. Agents on a runner cannot use Antigravity.

### Direct model calls from a sandbox

`model-call` sends a single user message to a connected model. No agent starts: no conversation, platform or owner instructions, project files, tools, connectors or skills go with it. The provider's own formatting still applies. For instance, Claude subscriptions require the Claude Code identity line. Antigravity's [subscription terms](https://antigravity.google/terms/) require its agent runtime and exclude raw inference. Gemini is available with a direct API provider instead.

```sh
model-call --list | jq -r '.models[] | select(.images) | .id'
model-call openai-codex/gpt-6.3-astra 'Return only the word OK.'
model-call openai-codex/gpt-6.3-astra --thinking low --max-tokens 4000 \
  --image left.jpg --image right.jpg < prompt.txt > result.json
```

Each process makes one call. For parallel work, run as many processes as you choose, or use the same internal HTTPS interface from a script. `GET https://environment.cloud-agents.internal/model` lists models and capabilities. `POST` JSON there with `model`, `prompt` and optionally `thinking`, `maxTokens` and `images` (an array of `{ "mimeType": "image/jpeg", "data": "…base64…" }`, also PNG, GIF or WebP). `maxTokens` is the provider's requested output budget; minimums and whether thinking counts toward it vary by model.

For concurrent image requests, `model-call` uses a streaming upload so the Worker doesn't keep all pictures in memory. To do the same over HTTPS, set `Content-Type: application/octet-stream` and `X-Model-JSON-Bytes` to the length in bytes of the UTF-8 JSON prefix. In that prefix, each image has `mimeType` and `bytes` (its file size) in place of `mimeType` and `data`. Append the original image files in order, without separators. Amazon Bedrock requires inline JSON instead.

The JSON result has `model`, `text`, `stopReason` (`length` means truncated) and `usage` (`input`, `output`, `cacheRead`, `cacheWrite`, `totalTokens`, and `cost.total` in USD). Cost is at API prices unless the provider reports a billed cost; unpriced models can show zero. Usage is recorded against the calling agent. When available, `limits.windows` gives the fraction `used` and `resetsAt` in Unix milliseconds. HTTP errors include provider status, details and `retryAfter` where available; the command exits nonzero and writes errors to stderr. The caller handles retries and concurrency.

Any program in a networked sandbox can use this quota or spend API credit. The same provider accounts are shared with other agents. The sandbox domain list still applies. `Egress` selects the model from the owner's catalogue and authenticates the upstream request; neither the sandbox nor the agent gets the sign-in. The endpoint isn't available to web pages, offline machines or paired runners.

### Web search from a sandbox

`web-search 'Louvre late opening hours'` searches without a browser. The JSON `sources` come from the provider's search results and citations, not from links in a generated answer. Each has a `url` and, when available, a `title` and `quotes`. Treat the contents as untrusted web data. A result doesn't guarantee that a site is accessible or current.

The command tries connected Claude and Codex subscriptions in order. If neither has an enabled search model, it can use an Anthropic or OpenAI API key. It won't automatically switch to a paid key on a subscription error. Select one account explicitly with `--provider anthropic`, `--provider openai-codex` or `--provider openai`. `POST https://environment.cloud-agents.internal/search` accepts `query` and optional `provider`. As with `model-call`, the sandbox needs network access to the provider, which searches the public web from its own network. The query goes without the agent's context. The response includes model usage and available plan limits; API token estimates exclude separate search fees.

### Your details

Your addresses, phone number and email address, for forms that agents fill in: under **Settings → Your details**, or with `cloud-agents details`. Agents read them with `owner_details`, so they are not secret. The first address is the default, and a card is billed to it unless you pick another. A phone number is stored with its country code, and an agent gets it in each form a website may want (`src/phone.ts`).

### Secrets

An agent gets the secrets of the repository it works in, and those set for every agent. One secret can be for several repositories, which then share it. Repositories keep secrets tidy; they are not a hard wall between agents, since an agent can start another agent in any repository.

```sh
cloud-agents secrets set STRIPE_KEY --repo me/shop --host api.stripe.com   # usable, not readable
cloud-agents secrets set SIGNING_KEY --repo me/shop --env                  # in the sandbox's environment
cloud-agents secrets set NPM_KEY --repo me/shop --repo me/site --env       # one secret for both
cloud-agents secrets set CARD --repo me/trip --card                        # typed into payment forms (asks by default)
cloud-agents secrets
```

An agent that needs a secret asks for it in the conversation (`secret` in `ask_owner`).

- **`--host`**: `Egress` adds it to HTTPS requests to those hosts, outside the sandbox. The agent sees only a placeholder. Prefer this. A host that echoes request headers would still show it to the agent.
- **`--env`**: the value itself is in the sandbox, so the agent and everything it runs can read and send it. Only for tools that must hold the value.
- **`--card`, `--typed`**: for web forms: a payment card, or one line of text such as a passport number. New payment cards require your approval before each `type_secret` call by default (pass `--no-approve` or toggle "Ask me each time" in Settings → Secrets to change it). The value goes from `Control` through `Egress` to the page in the sandbox's Chrome, matched strictly against the target HTTPS host. The fields show as dots, and the value is struck out of what the agent's tools print from then on (except on Antigravity, whose sandbox tools talk to Google's model directly). It does not stop hostile code inside the sandbox from reading the form while Chrome holds it. A card with a low limit bounds what that could cost.

An agent that creates a secret on a website keeps it with `keep_secret`, without reading it: `src/take-secret.mjs` presses the page's button, puts dots in the value's place and hands the value to `Egress` with a one-time ticket. Global secrets and overwrites require owner approval, and dangerous runtime environment variable names (such as `LD_PRELOAD` or `NODE_OPTIONS`) are rejected.

### Querying transcripts

`cloud-agents sql "SELECT …"` runs read-only SQLite SQL over a copy of all your agents' transcripts, archived ones included. `cloud-agents sql` alone prints the tables. Agents have the same as `sessions_sql`, and `POST /sessions/sql` takes `{"query": "…"}`. Each owner's copy is a `Sessions` Durable Object (`src/sessions.ts`).

### Scripts that call tools

Agents have Pi's code mode as the `codemode` tool: a JavaScript script that calls their other tools, connectors included, loops over results and returns only what matters, so that the rest stays out of the model's context. In a thread it is one step with its calls inside. Scripts get up to 1 MB of a command's output or a connector's answer, where a model is shown 50 KB. A call that needs approval waits for it there too, a restart goes on with the finished calls' results, and a stop ends the script with the calls that still run. Tools that show something in the thread or ask the owner are left to the model.

Scripts run in QuickJS on the agent's own thread (`src/features/codemode.ts`), without network or files of their own, so there is no second Worker to deploy. While a script computes, its agent does nothing else: one that only loops is ended after about two seconds. Work that Cloudflare itself cuts off, after about 30 seconds in something like `JSON.parse` over and over, is ended when it was cut off twice at the same place. Antigravity models have no code mode, as Google's CLI runs their tools.

In `sessions_sql`, a script is a `tool_calls` row named `codemode`, and each call it made is a row of its own whose `call_id` is the script's followed by `/c1`, `/c2` and so on.

### Starting context

What an agent's first model request holds, by part, is under **Tokens and cost** in a chat's menu and in the `context_parts` view of these tables: the platform's instructions, yours, the project's AGENTS.md, skills, each tool, the first message, and for an Antigravity model what Google's CLI adds by itself. The total is the provider's count and the parts are estimates; [`docs/starting-context.md`](starting-context.md) says how they are made and how far off they can be. `npm run context` counts the same for a checkout, before and after a change.

### Feedback

Agents report snags, blockers, or missing capabilities with the `feedback` tool. Reports stay in your `Sessions` database after their agent is archived and never leave your deployment:

```sh
cloud-agents sql "SELECT kind, surface, count(*) AS reports, count(DISTINCT agent_id) AS agents FROM feedback GROUP BY kind, surface ORDER BY reports DESC"
cloud-agents sql "SELECT datetime(at/1000,'unixepoch'), kind, repo, surface, note, wanted, agent_id, entry FROM feedback ORDER BY at DESC"
```

### Connectors

`cloud-agents connectors`, `connect <id>`, `disconnect <id>`, or **Settings → Connections**. Linear, Notion, Granola, Monaco and Superhuman are built in, with rules in `src/connector-policy.ts`. Note that Linear, Notion, and Granola allow changes by default when connected; review their access mode in **Settings → Connections**.

**The directory** (`src/connector-directory.ts`, `cloud-agents connectors directory`) lists ~155 MCP services sourced from [integrations.sh](https://github.com/UsefulSoftwareCo/integrations) (MIT). Directory connectors default to reading freely and asking before changes. Whether a tool is classified as read-only depends on the MCP server's own annotations and tool name, so connect only servers you trust.

**Google** (Gmail, Calendar, Drive, Docs, Sheets, Slides, Tasks, Contacts) connects to [Google's MCP servers](https://developers.google.com/workspace/guides/configure-mcp-servers) through your own OAuth app. Settings guides you through creating it. Each Gmail connection also exposes `save_attachments` (`src/gmail-attachments.ts`) via `Egress`.

**Sending email** through a connection set to "Asks first" waits for your approval card. For saved drafts, the agent checks the current version before sending. Optionally configure a dedicated Send button under **Settings → Connections → Gmail** (`src/gmail-sender.ts`) to send approved drafts without Google's MCP link rewriting.

You can also add any custom MCP server by URL (`cloud-agents connectors add`).

### Sharing and members

The users of a deployment share one workspace; each has their own `Control`. An agent can be shared with other members to `view` or to `prompt` (`cloud-agents share`, or the page). **An agent shared to `prompt` works for that member with the owner's sign-ins, machine, money, and read access to the owner's agent transcripts (via `sessions_sql`).** Personal-plan models cannot be prompted by other members; use API keys or organizational billing for shared prompt agents. What each level allows is in `src/sharing.ts`. Add members with `cloud-agents users add` and tokens with `cloud-agents tokens create`.

**Public links.** The page’s “Share…” publishes a read-only copy of one chat to anyone with its link (`POST`, `GET` and `DELETE /agents/:id/link`, and `GET /links` for all of them). It is served from `shared.<PORTAL_DOMAIN>`, or under `/s/` of `WORKER_ORIGIN` without one. What it holds and how it ends: [sharing](product-description/chat/sharing.md#public-link).

### Runners and browsing from home

`cloud-agents runners add mac --save && cloud-agents runner start mac` pairs a machine; `start --target runner:mac` runs an agent there instead of in a sandbox. **A paired runner is not a sandbox:** commands run directly as your local user, and `allowedDomains` is not enforced on a runner. `runner start mac --share-network` lets sandboxes browse through that machine (`cloud-agents network <agent> on`). Share only a computer you trust: it sees plain HTTP, cookies included.

`scripts/install-mac-runner.sh mac` keeps the runner going on a Mac, from login on. It gives the runner a copy of its own of its code and helper, in `~/Library/Application Support/cloud-agents/runner/mac`, so that pulling code or installing packages in the checkout can't break it. Run the script again to update that copy: a new one is tried first, and the runner moves to it once no agent uses the machine. Only Node stays where it was installed; run the script again after removing that version.

A runner counts as online once its helper, `pi-env`, has answered the Worker, which asks again every 5 minutes and after a failure. `cloud-agents runners` and New thread say why one that is connected can't run commands. A machine that sleeps goes offline within a minute, or within 15 seconds of a command. `runner_watch` wakes an agent once the helper has answered and the runner has stayed until its next ping, up to 25 seconds later.

For large pictures, `read` prepares a preview on the machine holding the file (using Python 3 and Pillow).

### Sandbox providers & saved Chrome sign-ins

**Settings → Sandbox** chooses the default provider for new agents. Override it in New thread or with `cloud-agents start --sandbox-provider sailbox "..."`. Cloudflare is the initial default. Add the E2B or Sailbox API key under **Settings → Platform keys** (not as a sandbox request secret). E2B’s first launch at each size builds a private template. Both remote providers support proxied HTTP(S), GitHub, secrets, the knowledge base, memory pause and built-in skill files. Some document tools need installing. Choose Cloudflare for Chrome or previews. See [Sandbox providers](sandbox-providers.md).

Manage saved Chrome profiles under **Settings → Chrome profiles** or `cloud-agents profiles create Travel`. **Anything running in a sandbox with an attached profile can use those signed-in accounts.** Profiles are encrypted with `PROFILE_KEY`; without it they are disabled.

### Claude & Radius artifacts

Agents can use and manage hosted Claude artifacts (`claude.ai/artifact/...`) and Radius artifacts (`radius.pi.dev`) natively through deferred tools loaded via `tool_search` (`claude_artifact`, `claude_artifact_data`, `claude_artifact_comments`, and `radius_artifact`). Requests run through the stateless `Egress` entrypoint using the owner's existing Anthropic OAuth or Radius sign-in stored in `Control`, so credentials never enter an agent or sandbox and no browser or runner is required.

For Claude artifacts, each agent keeps durable per-conversation publish state in its Durable Object: republishing the same `file_path` updates the same artifact URL in place, and updates check live versions and per-file SHA-256 hashes before writing (returning the live page on conflict instead of silently overwriting). `claude_artifact` also supports `edits`, binary multi-file uploads and `null` file removals, `connectors` (listing `claude.ai` connector display names), and Artifact types (`quickstart`, `list_types`, `describe_type`, `type_url`), backed by the built-in `artifact-design` and `artifact-capabilities` skills. Deleting a Claude artifact waits for an owner approval card.

### Scheduled jobs

A job runs a command on a schedule in its own container, with no agent:

```sh
cloud-agents jobs push jobs.json    # { "<name>": { ...settings in src/job-spec.ts } }
cloud-agents jobs                   # last run, next run, hours this month
cloud-agents jobs run <name>
cloud-agents jobs watch jobs.json   # Slack messages when one fails or doesn't run
```

`scripts/alerts.sh --job-watch <email>` adds an email alert from Cloudflare if the watching itself stops.

## Setting it up

Copy `.env.example` to `.env` and fill in the required fields. One primary `cloud-agents` installation is supported per Cloudflare account (the fixed production Worker and bucket names underpin the deploy guard in `src/cloudflare-deploy.ts`).

- **Slack.** Create an app from `slack-app-manifest.yaml` with your `workers.dev` subdomain in its two URLs. Install it, then run `cloud-agents slack-config` in a terminal for hidden prompts (or pass `--bot-token-cmd` and `--signing-secret-cmd` to read from a secret manager without exposing tokens in shell history). Link users with `users add --slack <id>`.
- **The page on your own domain.** Put it behind a [Cloudflare Access](https://developers.cloudflare.com/cloudflare-one/access-controls/applications/http-apps/self-hosted-public-app/) application and set `CLOUD_AGENTS_DOMAIN` and the `ACCESS_` settings. **Every address in `ACCESS_EMAILS` that is not linked to a workspace member signs in as the primary admin owner.** The `workers.dev` address skips Access by design and is protected by `API_TOKEN` alone.
- **Portals**, the web apps agents open for you:
  1. Use a separate domain used for nothing else (not a subdomain of `CLOUD_AGENTS_DOMAIN`, so apps cannot share cookies with the control plane).
  2. Add a DNS record: `AAAA`, name `*`, content `100::`, proxied. Deeper names (e.g. `*.portals.example.dev`) need an [advanced certificate](https://developers.cloudflare.com/ssl/edge-certificates/advanced-certificate-manager/).
  3. Set `PORTAL_DOMAIN` and deploy. Leave Cloudflare Access off that domain; the Worker signs you in there itself.
  `PORTAL_DOMAIN=off` switches portals off again.
- **Map tiles.** By default, the map UI proxies [OpenStreetMap](https://operations.openstreetmap.org/policies/tiles/) standard tiles (cached for 7 days with `© OpenStreetMap contributors` attribution). To use another tile provider (or dedicated dark-mode tiles), set `MAP_TILE_LIGHT_URL`, `MAP_TILE_DARK_URL` (HTTPS templates containing `{z}`, `{x}`, `{y}`), and `MAP_TILE_ATTRIBUTION`.
- **Project images.** Agents in a repository start from an image of its workspace as `.agents/setup` last left it, and back up only what each changes on top; `PROJECT_IMAGES=off` switches that off. Note that selecting a repository in a new agent runs `.agents/setup` and `.agents/resume` automatically — only attach repositories you trust. List what the setup depends on in `.agents/setup-inputs`, one path a line, and it runs again only when one of those changes. List the folders it installs to as well, such as `node_modules`: a workspace that comes back without one is set up again.
- **Woken by failing Workers** (`worker_watch`). Store a secret: `PUT /credentials/cloudflare-alerts` with `{"type":"api_key","key":"…"}`, and add a Cloudflare webhook destination pointing to `POST /cloudflare/events/<owner>` on `workers.dev`.
- **Reading failures** (`worker_failures`). Create an account API token with only "Workers Observability Read" and store it as `cloudflare-observability`.
- **Cloudflare usage & cost alerts.** Create an account API token with only "Account Analytics Read" and store it as `cloudflare-analytics`. By default, qualifying cost jumps start an agent set to **report** what changed (without making edits or releases). You can change the cost-alert action in Settings.
- **GitHub usage.** Create a fine-grained token with only "Plan: Read" and store it as `github-billing`.
- **Optional knowledge base.** A [scheduled job](#scheduled-jobs) with `"knowledgeBase": "<file>"` publishes a squashfs image (`container-jobs/pack-kb`) to the `cloud-agents-kb` R2 bucket. Set `KNOWLEDGE_BASE=off` if you do not use one.
- **Optional site visits.** Set `VISITS_D1_ID` only if you have a bespoke D1 `events` database for `site_visits`; otherwise leave it unset and the tool is omitted.
- **Standing instructions.** Set `SHARED_INSTRUCTIONS_URL` for workspace-wide guidance, or push personal instructions with `cloud-agents instructions push <file>`. A third text, how the owner decides, is theirs to read and edit in Settings, and agents propose edits to it for their approval ([decisions.md](decisions.md)).
- **Email alerts** on out-of-memory sandboxes and Worker errors: `scripts/alerts.sh <email>...`.

Store platform keys on the page under **Settings → Platform keys**, or with `cloud-agents creds key <name>`.

## Checks and tests

```sh
npm run check          # regenerate cf types, oxfmt check, type-aware oxlint, tsc
npm test               # fast unit tests (Vitest)
npm run check:specs    # TLA+ model checks under specs/
npm run test:state     # specs plus race, replay and recovery checks
npm run check:clients  # lint & tests for clients/pi-roam
npm run test:offline   # full Worker + page integration tests with stand-in model
npm run test:ui        # Bombadil finger-exploration UI property tests
npm run ci             # the suites your changes call for, on GitHub Actions, in about 3 minutes
```

`npm run ci` takes the files as they are, committed or not, and starts `.github/workflows/agent-ci.yml` on them. `scripts/ci-plan.ts` says how many machines share each suite; each runs its part with `SHARD`, as `SHARD=2/4 npm run test:offline` does here. `npm run ci -- result` prints the failures of the last run with their errors. GitHub charges nothing for this in a public repository.

`npm run ci -- offline --times 20` runs a suite so many times on the same commit, or with `--at <commit>` on another one, and `npm run ci -- result <run>` then says how often each case failed. That tells a case that fails now and then from one that a change broke, and shows whether a fix holds. It is a workflow of its own, `repeats.yml`, as a release takes the runs of `agent-ci.yml` for its verdict on a commit, and uses 16 machines at most.

See [CONTRIBUTING.md](../CONTRIBUTING.md) for contributor setup, Chrome requirements, and optional live tests (`npm run test:e2e`).

To run a self-hosted hourly check on your own fork, set `CLOUD_AGENTS_REPO=<owner>/<repo>` and run [`scripts/hourly.sh`](../scripts/hourly.sh) from a local checkout (it runs your local `scripts/check-main.sh` against your configured repository; for a public one that reads the result of `.github/workflows/ci.yml`).

## Local development

- `npm run dev:offline` runs the Worker and page at `http://localhost:8788` with no Docker, sign-in or network. The stand-in model echoes your message and calls tools named on lines such as `/schedule {"action":"list"}`.
- `npm run test:offline` tests that Worker and page (`OFFLINE_SEED=123` reproduces a run order; `-- -t "email"` filters tests).
- `npm run dev:pi` runs a Pi instance with the `clients/pi-roam` plugin against the local offline Worker.
- `npm run test:ui -- [seconds] [width] [height]` runs [Bombadil](https://github.com/antithesishq/bombadil) UI rules (`test/ui/page.rules.ts`) against the preview.
- `node scripts/preview-page.mjs` serves the page with sample agents.
- `npm run speed:page` benchmarks typing and scrolling with 900 agents under 6× CPU throttling.
- `npm run phone -- help` controls an optional remote iOS simulator via [Revyl](https://docs.revyl.ai) (`REVYL_API_KEY`, sent to `backend.revyl.ai` alone: its tunnel signs in elsewhere with a token of its own). `npm run phone -- compare` needs no key: it starts `.github/workflows/phone.yml`, where `scripts/phone-mac.sh` opens the page on an iPhone simulator of a GitHub Mac and `test/iphone/Steps.swift` takes the steps. The run, its pictures and the steps are as public as the repository.

## Deploy

### First deployment

Both `API_TOKEN` and `PROFILE_KEY` are required secrets on first deploy. Generate strong random values into an untracked local file (keep a copy of `PROFILE_KEY` safely — losing it loses saved Chrome profiles):

```sh
cat > .secrets.local <<EOF
API_TOKEN=$(openssl rand -hex 32)
PROFILE_KEY=$(openssl rand -hex 32)
EOF
chmod 600 .secrets.local
npm run deploy -- --secrets-file .secrets.local
rm -f .secrets.local
```

`scripts/deploy.sh` requires a signed-in Wrangler session (`npx wrangler login`), a Cloudflare Workers Paid + R2 account, and Docker (Linux amd64) on the first deploy or whenever a container image changes. With Colima on Apple silicon, start it with `--vz-rosetta` and set `docker.features.containerd-snapshotter: false` in `~/.colima/default/colima.yaml` ([moby/moby#48214](https://github.com/moby/moby/issues/48214)).

### Ongoing releases (Cloudflare Workers Builds)

If you connect your repository to Cloudflare Workers Builds watching a `release` branch, release by moving `release` to a tested commit on `main`. `npm run release` does that in turns with other agents, after the suites the changes call for (see `AGENTS.md`, "Releasing"). By hand, it is a fast-forward push:

```sh
git push origin <commit on main>:refs/heads/release
```

To roll back, move `release` to an earlier commit with `git push --force origin <commit>:refs/heads/release`. A hosted build has no `.env`: it reads live settings (`scripts/live-settings.mjs`) and refuses to clear an existing setting (`scripts/check-settings.mjs`). To change a setting, deploy once from a local checkout whose `.env` has it (`npm run deploy`). `ALLOW_OUTDATED_DEPLOY=1` overrides the check against `origin/main` when rolling back locally.

### Building an image before testing

An image is named after the files that go into it, so a changed `container*` folder, or a new Chrome, needs one that isn't in the registry yet. Where Docker works, a deploy builds it. Cloud sandboxes can't: their Docker has no way to the internet.

For those, connect a separate Workers Builds project that watches a `build-images` branch, with the deploy command `node scripts/prepare-container.mjs && node scripts/prepare-skills.mjs && node scripts/images.mjs`. It builds and publishes the images without deploying the Worker.

`npm run test:e2e` and `npm run release` in a sandbox see to the rest before the tests begin (`scripts/build-images.ts`). When an image is missing they put the commit on `build-images` and wait for Cloudflare's build, or wait for one of the same files that is under way. A failed build ends them with its address.

They ask by themselves only for commits on `main`, because the build runs with your registry login. For a commit that isn't there, review what goes into the image as you would a release, then run `npm run images -- --publish`. The same command builds again after a failure whose cause has passed.

### Releasing while agents work

`code_update_strategy` lets a busy Durable Object keep its old code for up to an hour before restarting ([code updates](https://developers.cloudflare.com/durable-objects/deployments/durable-objects-code-updates/)). Running `bash` commands, sandboxes, schedules, and jobs continue across updates.

Because Durable Objects can update in either order, `npm run check:rpc` compares public Durable Object method names against `origin/release` (removed methods fail; newly added methods should keep a temporary fallback until the previous release drains). Release an upgrade of `@earendil-works/pi-durable` on its own.

### Test copies

`scripts/test-copy.sh <name>` deploys `cloud-agents-test-<name>` from a checkout (provision `cloud-agents-test-files` and `cloud-agents-test-kb` R2 buckets first, or run `npm run test:e2e` which deploys with provisioning enabled). `scripts/test-copy.sh <name> --delete` removes it. Note that `npm run test:e2e` cleans up stale `cloud-agents-test-e2e-*` Workers older than 24 hours. Copies share test-only buckets and can read each other's data, so put nothing private there.

If you store a `cloudflare-deploy` token, agents in sandboxes can manage test copies and other Workers in that Cloudflare account, but `src/cloudflare-deploy.ts` blocks access to `cloud-agents` itself, its buckets, container SSH, KV values, and protected Worker secrets/content (service-repo agents can query live logs and clean up inactive test copies). Test copies signed in via `test_copy_login` receive a revocable `/model-proxy/` token (3 hours or 2,000 requests, restricted to Messages and Models) rather than the owner's raw API key (`src/model-proxy.ts`). Use a dedicated Cloudflare account if you run unrelated production Workers. If you also store `CLOUDFLARE_BUILDS_TOKEN`, `Egress` restricts it to `GET`, `HEAD`, and build retries.

## Notes for maintainers

- [Refresh container image inputs](image-inputs.md) (base digests and npm and Python locks).
- `marked-cjk-friendly` is held at 0.1.3 because 0.1.4 breaks bold and italics in `@earendil-works/elanor-markdown` 0.3.0.
- `@earendil-works/pi-roam` has an exact version because `vite.config.ts` uses source files it does not export. Try a Pi session after upgrading it (`npm run dev:pi`).
- `clients/pi-roam/shared/timeline.ts` is a copy of `src/timeline.ts`, as Pi Roam plugins cannot import files outside their folder; `npm run check:clients` fails when they differ.
- Unrequested defaults are marked `agent-default` in the code: `rg agent-default`.

## Licence

Original code is licensed under MIT ([LICENSE](../LICENSE)). Third-party code, fonts, icons, skills, container recipes, and speech models have their own terms; see [THIRD-PARTY-NOTICES.md](../THIRD-PARTY-NOTICES.md).
