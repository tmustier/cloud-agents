# cloud-agents

Durable [Pi](https://pi.dev) agents on Cloudflare. Start as many as you like from the command line, the page or Pi. Each keeps working when your Mac is closed and has its own Linux sandbox.

This README covers setting it up, using it and releasing it. How a part behaves is in its code and tests. The agents' tools describe themselves to the model in their code, mostly `src/agent.ts`.

## The parts

| Part                                               | Where                                                                      |
| -------------------------------------------------- | -------------------------------------------------------------------------- |
| An agent: a Durable Object running pi-durable      | `src/agent.ts`                                                             |
| Its sandbox container                              | `src/sandbox.ts`, `container/`                                             |
| Each owner's credentials, agents and settings      | `Control`, `src/control.ts`                                                |
| Users, tokens, Slack routing                       | `Directory`, `src/directory.ts`                                            |
| Every request out of a sandbox; adds credentials   | `Egress`, `src/egress.ts`                                                  |
| A paired Mac or other machine instead of a sandbox | `src/runner.ts`, `cli/runner.ts`                                           |
| Scheduled jobs in containers of their own          | `src/job.ts`, `src/job-spec.ts`, `container-jobs/`                         |
| The page for phones and browsers                   | `web/`, `src/web.ts`                                                       |
| Slack                                              | `src/slack.ts`, `slack-app-manifest.yaml`                                  |
| Pi sessions on the Worker, and the Pi Roam plugin  | `src/pi-session/`, `clients/pi-roam` ([README](clients/pi-roam/README.md)) |
| The command line                                   | `cli/cloud-agents.ts`                                                      |
| Races, recovery and TLA+ models                    | [State checks](specs/README.md)                                            |

`Control` stores sign-ins. `Egress` adds credentials to eligible requests outside the sandbox. Software in the sandbox can still use those permissions. Antigravity runs signed in inside its sandbox; environment secrets and approved form values also enter the sandbox. See [Secrets](#secrets), [build and release security](docs/build-trust.md) and the [architecture map](docs/architecture.html).

## Use it

```sh
npm ci --ignore-scripts
node cli/cloud-agents.ts config https://cloud-agents.<your-subdomain>.workers.dev <API_TOKEN>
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

On the page, tap the microphone, speak and tap **Finish**. With **GPT-6.3 Astra** on OpenAI Codex, the recording becomes a WAV attachment. Send it alone or with text. Astra receives the sound itself and can use `read_audio` to listen to files on its machine. Its 25 MB limit allows about eight and a half minutes. Other files can be of any size: a large one goes up in parts, and an agent in a sandbox finds each file at the path its message gives, copied there once a command names it.

With other models, the browser sends short phrases to Whisper on Cloudflare Workers AI while you speak. A live transcript appears above the draft. **Finish** puts it in the message box to edit before sending. **Cancel** drops the preview without changing your draft. If live transcription is unavailable, the browser transcribes the whole recording on Finish. The agent gets only the text. Dictation needs the live Workers AI binding (not included on test copies or offline). Use the speaker under an answer to hear it read by your browser, if your device has a speech voice.

In a chat, tap the phone button to start **live voice** directly with the agent (powered by `pi-speech` in the `Speech` container: Silero VAD + Parakeet STT + Supertonic 3 TTS, running on CPU with barge-in and streaming sentence-by-sentence speech for any model). Saying "stop" cancels speech and stops the agent. Pick your voice, language, speed and pause under Settings → Voice.

With **Choose for me** as its project, **New agent** takes several things at once, written or spoken, and sends each in your own words to the thread it is about, or to a new one when unsure. The list then starts with **Just sent**, where **Change** moves one to another thread, starts a new one with it, or takes it back. A question about your threads is answered there. A small request to Claude Opus 5.6, or GPT-6.3 Astra without a Claude sign-in, does the sorting. Pulling the **+** aside and talking works the same way while the list shows all projects.

Press and hold the phone button in a chat (or tap it on **New agent**) to start a two-way call with **Codex Live** using your OpenAI Codex sign-in instead. This is a separate voice model, not the chat model. The green meter shows local microphone input. Codex is asked to greet you, and captions show what it heard and what it said. If the browser blocks playback, tap **Enable sound**. Codex can answer directly or immediately send tasks, including your words since the last handoff, to the agent. If the agent is busy, it gets the request after its current step instead of waiting for the whole job to finish. Its updates and answers go back to Codex Live while you’re connected. On **New agent**, the first task you speak starts the agent with the project and model picked there, and the call goes on in its chat. **Hang up** ends the call, not work already sent; so does leaving the chat. Calls use WebRTC and need microphone permission and access to Codex Live on your plan.

### Credentials

Cloud agents need sign-ins of their own: refresh tokens rotate, so sharing Pi's would sign one side out. Sign in on the page under Models, or with `cloud-agents login anthropic` / `login openai-codex`. Models also has every other provider Pi knows that works here, such as xAI (Grok) and Radius, and takes custom ones that speak OpenAI’s or Anthropic’s API. Store API keys there too and the GitHub token under Settings → Connections, or with `cloud-agents creds key <name>` and `creds github`.

A Google AI plan works through Antigravity: sign in under Models, then pick an `antigravity/…` model. Such an agent is Google's own `agy` CLI in the sandbox, with our tools, as Google's terms ask; `docs/antigravity/README.md` says how. Its sign-in file is in the sandbox while it runs, so the agent can read it. Agents on a runner can't use it.

### Your details

Your addresses, phone number and email address, for the forms that agents fill in: under Your details in the page's Settings, or with `cloud-agents details`. Agents read them with `owner_details`, so they are not secret. The first address is the default, and a card is billed to it unless you pick another. A phone number is stored with its country code, and an agent gets it in each form a website may want: with a menu of countries, without the code, or as written inside the country (`src/phone.ts`).

### Secrets

An agent gets the secrets of the repository it works in, and those set for every agent. One secret can be for several repositories, which then share it: a new value is for all of them. Repositories keep secrets tidy; they are not a wall between agents, since any agent can start one in any of your repositories.

```sh
cloud-agents secrets set STRIPE_KEY --repo me/shop --host api.stripe.com   # usable, not readable
cloud-agents secrets set SIGNING_KEY --repo me/shop --env                  # in the sandbox's environment
cloud-agents secrets set NPM_KEY --repo me/shop --repo me/site --env       # one secret for both
cloud-agents secrets set CARD --repo me/trip --card                        # typed into payment forms
cloud-agents secrets
```

An agent that needs one asks for it in the conversation, with a form that lacks only the value (`secret` in `ask_owner`).

- **`--host`**: `Egress` adds it to HTTPS requests to those hosts, outside the sandbox. The agent sees only a placeholder. Prefer this. A host that echoes request headers would show it to the agent.
- **`--env`**: the value itself is in the sandbox, so the agent and everything it runs can read and send it. Only for tools that must hold the value.
- **`--card`, `--typed`**: for web forms: a payment card, or one line of text such as a passport number. The agent calls `type_secret` with the site and what it is for; pass `--approve` (or switch on "Ask me each time" in Settings → Secrets) to require your approval before each call (off by default). The value then goes from `Control` through `Egress` to the page in the sandbox's Chrome: a card through Chrome's own autofill, text into the field with the cursor. The fields show as dots, and the value is struck out of what the agent's tools print from then on (except on Antigravity, whose own sandbox tools reach Google's model directly without passing through Worker-side output redaction). This keeps the value out of transcripts, screenshots and the model. It does not stop an agent that a web page has talked into misbehaving: Chrome runs in its sandbox, where it could read the form. A card with a low limit bounds what that could cost.

An agent that makes a secret on a website keeps it with `keep_secret`, without reading it: a script in the sandbox (`src/take-secret.mjs`) presses the page's button, puts dots in the value's place and hands the value to `Egress` with a ticket that works once, for one place in `Control`. The agent hears its length. It is struck out of what the agent's tools print from then on, as typed ones are, and with the same limits: a page may still hold the value where nobody sees it, such as in a download link, and an agent that digs for it there finds it.

### Querying transcripts

`cloud-agents sql "SELECT …"` runs read-only SQLite SQL over a copy of all your agents' transcripts, archived ones included. It covers when each message came, the model, tokens, cost at API prices, tool calls and how long they took, and `turns`, kept up to date as messages are copied in. `cloud-agents sql` alone prints the tables. Agents have the same as `sessions_sql`, and `POST /sessions/sql` takes `{"query": "…"}`. Each owner's copy is a `Sessions` Durable Object (`src/sessions.ts`). A query first copies whatever agents said since the last one, so the first query wakes every agent once and can take a while.

### Feedback

Agents say what got in their way with the `feedback` tool: a `snag` they worked past, a `blocker` that stopped part of the work or left it to their owner, or something `missing` that they would have used. Each has a short `note`, the affected `surface`, and optionally what they `wanted` and why, and some `context`. Read the reports yourself, or ask an agent to sort them:

```sh
cloud-agents sql "SELECT kind, surface, count(*) AS reports, count(DISTINCT agent_id) AS agents FROM feedback GROUP BY kind, surface ORDER BY reports DESC"
cloud-agents sql "SELECT datetime(at/1000,'unixepoch'), kind, repo, surface, note, wanted, agent_id, entry FROM feedback ORDER BY at DESC"
```

Reports stay after their agent is archived. Each links to the transcript (`agent_id`, result `entry`, `call_id`) and has the starting repo, sandbox or runner, Worker revision, model, thinking level, speed, and tokens used by the reporting model call (including cache and output) alongside the context window. Join `agents` on `agent_id` for the project or parent. Reports from before 29 December 2026, when the tool was called `papercut`, are all snags.

Agents work past much without reporting it, so look at failed tool results in `messages` (`is_error = 1`) too.

Nothing goes to GitHub, a project file or a notification. Agents are asked to omit private content. The tool rejects common credential patterns and email addresses. Like other tool calls, even rejected attempts are in the transcript, visible to anyone the agent is shared with.

### Connectors

`cloud-agents connectors`, `connect <id>`, `disconnect <id>`, or Settings → Connections. Linear, Notion, Granola, Monaco and Superhuman are built in, with rules in `src/connector-policy.ts`. Superhuman reaches several email accounts over one connection: add each there, or with `cloud-agents accounts superhuman add`.

**The directory** (`src/connector-directory.ts`, `cloud-agents connectors directory`) has about 155 more services that connect with a sign-in, each as often as you have accounts there. Each listed one led to its sign-in, or connected without one, from a Worker on 2026-12-27; names and addresses come from [integrations.sh](https://github.com/UsefulSoftwareCo/integrations) (MIT). Some, such as Figma, only let in apps they approved, and the directory says so. Agents read freely in them and ask before a change, unless you pick otherwise. Their logos (`web/public/connector-icons`) are square and fill the page's rounded frame: one with a background of its own reaches the edges, and one without has a transparent margin and shows the frame's, white in light mode and dark in dark mode. A mark too dark for that has white in the file. Raise `LOGOS` in `web/connector-directory.tsx` when you change one.

**Google** (Gmail, Calendar, Drive, Docs, Sheets, Slides, Tasks, Contacts) goes straight to [Google's own MCP servers](https://developers.google.com/workspace/guides/configure-mcp-servers), through an OAuth app of yours. Settings leads you through making it, once for each Google account.

**Files in emails**: Google's server for agents lists them and hands none out. Each Gmail connection therefore has a tool of ours, `save_attachments` (`src/gmail-attachments.ts`). `Egress` asks Gmail itself for the files, with the sign-in that the agents' connection has already, and the agent's machine gets them.

**Sending email** through a connection set to "Asks first" waits for your approval. With "Full access" it goes out without it, unless Gmail's own server asks for a confirmation, which you get as a card. So far it has for every email to somebody else, and not for one only to the connected address, which went out at once; Google doesn't document when it asks. One approval covers the same confirmation from Gmail, not a changed message or a new warning. For saved drafts the agent checks the current version before sending. This does not lock the draft against edits at the service.

**A Send button of your own** (Settings → Connections → Gmail) sends what you approve through a sign-in of yours instead of Google's server for agents, which [turns every link into one through google.com](https://github.com/google/mcp/issues/69). Google wants [a client of its own](https://support.google.com/cloud/answer/15549257) for that, next to the one for agents, and it can manage drafts and send, not open other mail. The email is still saved as a draft by Google's server; `src/gmail-sender.ts` then puts its links back and sends that draft, once, and only with an approval that `Control` has on record. Agents get no tool for it. An email that goes out without a card, or a forward of one with files, still goes the other way. Whether Google's [terms for AI tools](https://workspace.google.com/terms/ai-tools/) cover an email that its owner reads and sends is not settled.

**An agent can set up a connection for you**: it makes the app where the service wants one, hands its secret to the platform with `keep_secret`, and signs in on its desktop with `connect_account`. You need to be signed in to the service there. It can also ask you to sign in on your own device (`connect` in `ask_owner`). A card in the chat shows the account and what was allowed. The address of a sign-in works once, for half an hour and for your connection only, and its answer goes to `Control`: an agent that holds it can finish the sign-in, with whatever account it is in, but doesn't get the access itself. For a Send button, only the connection's own account is taken.

You can also add any MCP server by its address (`cloud-agents connectors add`). Whether one of its tools only reads is what that server says, so add only servers you trust.

### Sharing and members

The users of a deployment are one workspace; each has their own `Control`. An agent can be shared with the other members to `view` or to `prompt` (`cloud-agents share`, or the page). **An agent shared to `prompt` works for a member with its owner's sign-ins, machine and money.** What each level allows is in `src/sharing.ts`. Add members with `cloud-agents users add` and tokens with `cloud-agents tokens create`.

### Runners and browsing from home

`cloud-agents runners add mac --save && cloud-agents runner start mac` pairs a machine; `start --target runner:mac` runs an agent there instead of in a sandbox. `runner start mac --share-network` lets sandboxes browse through that machine (`cloud-agents network <agent> on`). Share only a computer you trust: it sees plain HTTP, cookies included. The agent can switch this itself, so it is not a firewall.

For large pictures, `read` prepares a preview on the machine holding the file. A `region` of `{ "x": 2000, "y": 0, "width": 800, "height": 600 }` reads the original pixels, counted from the top left. Both operations use Python 3 and Pillow. Sandboxes have them. A runner can use an installed Pillow or one already in the local `uv` cache; without it the agent gets a diagnostic rather than a preview.

### Saved Chrome sign-ins

**Settings → Sandbox** chooses the default provider for new agents. Override it in New agent or with `cloud-agents start --sandbox-provider sailbox "..."`. Cloudflare is the initial default. Add a Sailbox key in **Settings → Platform keys** to use Sail’s Devbox image. Both Sailbox and E2B support proxied HTTP(S), GitHub, secrets, the knowledge base and memory pause. Choose Cloudflare for Chrome, previews or built-in skills. For a new E2B team, run `node scripts/e2b-templates.mjs` once with `E2B_API_KEY` set, then add that team's key in Settings → Platform keys. The private templates start at 2 GiB and allow a move to 3, 4 or 6 GiB. [Sandbox providers](docs/sandbox-providers.md) covers key storage, network and image differences, and the machine contract.

Manage profiles under Settings → Chrome profiles or with `cloud-agents profiles create Travel`, then pick one in New agent, an agent's menu, `agent_start`, or `start --profile Travel`. **Anything running in that sandbox can use those accounts.** Profiles are encrypted with `PROFILE_KEY` (see [Deploy](#deploy)); without it they are off.

### Scheduled jobs

A job runs a command on a schedule in its own container, with no agent. Use one for work that is a script.

```sh
cloud-agents jobs push jobs.json    # { "<name>": { ...settings in src/job-spec.ts } }
cloud-agents jobs                   # last run, next run, hours this month
cloud-agents jobs run <name>
cloud-agents jobs watch jobs.json   # Slack messages when one fails or doesn't run
```

`scripts/alerts.sh --job-watch <email>` adds an email from Cloudflare if the watching itself stops.

## Setting it up

Copy `.env.example` to `.env` and fill it in; it says what each setting is for. Then [deploy](#deploy).

- **Slack.** Create an app from `slack-app-manifest.yaml`, with your workers.dev subdomain in its two URLs. Install it, then `cloud-agents slack-config --bot-token xoxb-… --signing-secret …`. Link users with `users add --slack <id>`.
- **The page on your own domain.** Put it behind a [Cloudflare Access](https://developers.cloudflare.com/cloudflare-one/access-controls/applications/http-apps/self-hosted-public-app/) application and set `CLOUD_AGENTS_DOMAIN` and the `ACCESS_` settings. The Worker checks Access's token on every request. Without them nobody can sign in to the page.
- **Portals**, the web apps agents open for you. In the Worker's Cloudflare account:
  1. Take a domain used for nothing else. A deploy refuses one under the page's registered domain (`scripts/portal-domain.ts`), because names there can set each other's cookies.
  2. Add a DNS record: `AAAA`, name `*`, content `100::`, proxied. A deeper name, such as `portals.example.dev`, needs `*.portals` and an [advanced certificate](https://developers.cloudflare.com/ssl/edge-certificates/advanced-certificate-manager/).
  3. Set `PORTAL_DOMAIN` and deploy. The deploy adds the route `*.<PORTAL_DOMAIN>/*`.
  4. Leave Access off that domain; the Worker signs you in there itself.

  `PORTAL_DOMAIN=off` switches them off again.

- **Fast starts.** `FAST_STARTS=on` keeps a repository's machine after its `.agents/setup` succeeds and starts the next agent there from it. Setup must then be safe to run twice. `cloud-agents setups` lists them; `setups rm <owner/name>` drops one. Normally a new commit runs setup again. A repository can list its setup inputs in `.agents/setup-inputs` (one literal Git path per line, relative to the root). On a shared machine, a new commit then runs setup only if one of those paths, the list or `.agents/setup` changed. This suits installs from lockfiles, not a build that depends on the whole tree. `.agents/resume` still runs on each start.
- **Woken by failing Workers** (`worker_watch`). Store a secret: `PUT /credentials/cloudflare-alerts` with `{"type":"api_key","key":"…"}`. In Cloudflare, add a webhook destination for `POST /cloudflare/events/<owner>` on the workers.dev address with that secret. Turn on [Workers Issues](https://developers.cloudflare.com/workers/observability/issues/) for each Worker, in its deploy configuration too, and send its issues to that destination.
- **Reading failures** (`worker_failures`). Make an account API token with only "Workers Observability Read" and store it as `cloudflare-observability`.
- **Cloudflare on Usage → Bills.** Make an account API token with only "Account Analytics Read" and store it as `cloudflare-analytics`. With it, when a day's costs jump (a product costing three times its usual and at least $3, or a whole day costing $10 or more at list price, that once a week while it lasts), Control starts an agent to find out why and to merge and release what is safe to fix, and messages you in Slack with a link to it. Every agent's requests to Cloudflare's GraphQL analytics (`api.cloudflare.com/client/v4/graphql`) get that key added by `Egress`, so they can look into costs too; it can only read. The `cloudflare-deploy` login, when stored, tells Control which Worker each database, bucket and Durable Object belongs to, so that Cost can count them for a project.
- **GitHub on Usage → Bills.** Make a fine-grained token with only "Plan: Read" (Usage has a link with it filled in) and store it as `github-billing`. `src/github-costs.ts` reads each day's usage with it.
- **What a push costs.** `Egress` notes the commits that agents put on GitHub, by `git push` or its API (`src/pushes.ts`). The checks GitHub then has on such a commit give the minutes of GitHub Actions and Cloudflare Workers Builds that the agent answers for; scheduled workflows, and pushes from a runner's own machine, belong to no agent. This needs only the `github` login.
- **What sandboxes need.** Each sandbox start logs `sandbox_started` (what started it, and how long the start, restoring its backup and setting up took), and each backup logs `sandbox_usage` (the most memory its programs held apart from the file cache, the disk used, and memory kills). Both, and each stop, are also kept for good in the `sandbox_events` table that `cloud-agents sql` and `sessions_sql` read. `node scripts/sandbox-usage.mjs [days]` sums them up from Workers Logs, which keeps 7 days, for choosing a sandbox's size and how long an idle one stays up (`src/sandbox.ts`: 60 seconds after its last command, 5 minutes while a program the agent started waits, longer while one keeps a tenth of the CPU busy, and at least 20 minutes after its owner last used it). Cloudflare’s adaptive machines keep 4 vCPUs. RAM starts at 2 GiB (`compact`); peaks above 1.7, 2.5 or 3.25 GiB recommend 3 (`small`), 4 (`medium`) or 6 (`big`) GiB. An OOM kill recommends one step up. Disk starts at 9 GB (12 GB for repositories); above 7 or 10 GB used it recommends 12 or 14 GB, independently of RAM. Starts log the agent and project recommendations in `preferred` and the actual `memoryMib` and `diskMb`. Warnings last a week; the agent recommendation drops one RAM step after three quieter runs and a 6 GiB project recommendation drops to 4 GiB after 24 quieter runs of the same kind (root or child). Only the next start changes. `node scripts/sandbox-usage.mjs 1` reports starts, recommended moves and causes, memory kills and estimated memory and disk cost by size for the past day's starts. In `sandbox_events`, take the maximum `allocationUsd` and `oomKills` per agent and `startedAt` before summing: each sample covers the machine's life so far. Usage → Cloudflare includes CPU and egress too.
- **Knowledge base.** A [scheduled job](#scheduled-jobs) with `"knowledgeBase": "<file>"` publishes that file when it succeeds; `container-jobs/pack-kb <clone> <file>` makes it from a clone of the knowledge base repository: a squashfs image of its searchable part with the search index built in. Sandboxes get it as `kb`: the first `kb` command on a machine mounts the published image, downloading it only when it changed (`sandbox_kb` logs how long that took).
- **Answers checked first.** `ANSWER_CHECK_REPOS` names the repositories, parted by commas, in whose threads a second reader goes over each answer before you are told of it, or `*` for every thread. Off when empty; without it, only `tmustier/cloud-agents`.
- **Standing instructions.** `SHARED_INSTRUCTIONS_URL` for everyone, then your own with `cloud-agents instructions push <file>` or `scripts/install-instructions-publisher.sh <file>`. New agents get them; running ones keep what they had.
- **Email alerts** on out-of-memory sandboxes and Worker errors: `scripts/alerts.sh <email>...`.

Store keys on the page under Settings → Platform keys, or with `cloud-agents creds key <name>`.

## Checks and tests

`npm run test:state` checks the models and exercises the real code under competing events in about three seconds. [State checks](specs/README.md) lists the assumptions, the traces checked in the offline Worker and the gaps.

Agents test their changes as they work (see [AGENTS.md](AGENTS.md)). Pull requests have no independent test run. `npm run ci -- check unit offline` pushes committed HEAD to a temporary branch and starts [Agent tests](.github/workflows/agent-ci.yml) on demand. Add `ui loads`, `clients` or `specs` as needed. These jobs use no deployment or model secrets. [Live tests](docs/overnight/devloop/e2e.md#github-actions) are a separate opt-in. Standard GitHub runners are free for public repositories; private ones spend the account's shared allowance. `images.yml` and `ios-link-proof` remain disabled in GitHub; changed images are built by the release itself.

The root npm check and test scripts append each result to `.wrangler/checks/` by suite. A failed run and the next pass point back to the failure. Receipts keep the revision, whether there were extra arguments, exit status and, when recognised, a source location or rule and error class. They omit arguments, assertion values and test output, and name a test only by words that its file has.

A failure that the change at hand doesn't explain gets one [issue](https://github.com/tmustier/cloud-agents/issues?q=label%3A%22failing+test%22) and one thread, however many agents meet it. The check says what GitHub knows of each case that failed: how many agents saw it, who is on it, or which commit fixed it when the checkout lacks that. `npm run failing -- "<case, or a part of it>"` adds what an agent saw, or opens the issue and gives a task to start a thread with ([`scripts/failing.ts`](scripts/failing.ts)). `Fixes #12` in a commit message closes the issue once on `main`. Issues hold the case, the receipt and what agents write, so they can be public. Where GitHub can’t be asked, the check says so.

Every hour a cloud agent runs [`scripts/check-main.sh`](scripts/check-main.sh). If `main` has moved, it checks a fresh archive of the latest commit: types, lint and formatting, unit tests, specs, client checks, page build and offline tests. Several pushes can share one run. A break can go unnoticed until the next run finishes. The script wakes the agent on failure; it investigates and alerts Thomas on Slack once per break, with the range since the last pass when available.

To recreate the schedule, use a dedicated cloud agent in this repo with `every_minutes: 60` and `script_minutes: 30` (agent default, not requested). Paste the contents of [`scripts/hourly.sh`](scripts/hourly.sh) as the scheduled script. It fetches the check script from `main` and wakes the agent after three hours without a result (agent default, not requested), even if GitHub is unreachable. Unit and offline tests get one retry (agent default, not requested), recorded in `.wrangler/hourly/retries.log`. A pass on retry still wakes the checking agent to investigate, without counting as a broken build. Its receipts survive the temporary checkout in `.wrangler/hourly/checks/`. The commit, last pass and result are in `.wrangler/hourly/status`, alongside the latest log and first failure log. Missing state means a fresh run.

The [eight decision checks](docs/overnight/devloop/choices.md) use real models with fictional tools. A separate cloud schedule checks whether a release changed the instructions or the tested models. Only then do the agents run again.

The e2e tests read an Anthropic sign-in from `~/.config/cloud-agents/trial-auth.json` and the GitHub token from `gh auth token`. A cloud agent can run them: see [docs/overnight/devloop/e2e.md](docs/overnight/devloop/e2e.md).

## Local development

- `npm run dev:offline` runs the Worker and page at `http://localhost:8788` with no Docker, sign-in or network. The model repeats your message and calls tools named on lines such as `/schedule {"action":"list"}`. Agents get no sandbox. This is a foreground server; start it in the background to run other commands in the same shell.
- `npm run test:offline` tests that Worker and page in about two minutes. It builds them once, and each test gets a Worker with data and an address of its own, so that none depends on what another left. They run several at a time and in a new order each time; the number it prints, as in `OFFLINE_SEED=123`, brings that order back. `-- -t "email"` runs only the tests with that in their name. In them a schedule's minute lasts 2 seconds, and the model takes its time only over a message that says "slowly".
- `npm run dev:pi` adds a Pi with the plugin in `clients/pi-roam`, signed in to that Worker. It prints what to open and press.
- `npm run test:ui -- [seconds] [width] [height]` explores the preview with [Bombadil](https://github.com/antithesishq/bombadil), pressing, swiping and writing as a finger does, and says which rule of `test/ui/page.rules.ts` broke and after which presses. Each run has its own preview, so several can run at once. On failure `.wrangler/checks/test-ui.log` names the folder with the full output and `trace.bin`, including a picture of each step. `npx bombadil browser inspect <trace.bin>` shows them. `npm run test:ui -- --reproduce <trace.bin> [width] [height]` tries the same actions in a fresh preview and says where it diverges if timing or page changes make that impossible. To replay just the presses of interest, use `npm run test:ui -- 8 --at /a/patches --press More --press 'Rename Security patches' --press Cancel`. A `--press` takes a label, `Going back`, or the full `FingerPress(…)` from the log for the same point and slide. It waits for each target in order, runs the usual rules, and fails if the allotted time ends before the last tap lands. The rules say what always holds, such as that nothing lies over the buttons. A bug on screen is worth a rule there.
- `node scripts/preview-page.mjs` serves the page with invented agents, which are at the top of the script.
- `npm run speed:page` types, scrolls and waits in that page with 900 agents and a long chat, in a Chrome slowed down 6 times (agent default, not requested), and says how long each pause was, what took the time and what the page asked the server for. `-- --only typing` runs some of it, and `-- --port 4173` measures a preview that runs already, such as another checkout's with `PREVIEW_MANY=900`.
- `npm run phone -- help` lists what an iPhone simulator can do with such a page. It is rented from [Limrun](https://docs.limrun.com) with the secret `LIMRUN_API_KEY`, and reaches this machine through a tunnel. An iPhone that nobody uses ends after 8 minutes, any after 45 (agent defaults, not requested).

## Deploy

Release by moving the `release` branch to a commit on `main`. Cloudflare Workers Builds then deploys it with its own login, so the machine that releases needs none:

```sh
gh api -X PATCH repos/<owner>/cloud-agents/git/refs/heads/release -f sha=<commit on main> -F force=false
```

The "Workers Builds: cloud-agents" check on that commit says how it went. To go back, move `release` to the earlier commit with `-F force=true`. A build has no `.env`: it keeps the settings the live Worker has (`scripts/live-settings.mjs`), and refuses to clear one (`scripts/check-settings.mjs`). To change a setting, deploy once from a checkout whose `.env` has it:

```sh
npm run deploy                     # scripts/deploy.sh; needs Wrangler signed in, and Docker if an image changed
printf '%s' "$TOKEN" | ./node_modules/.bin/wrangler secret put API_TOKEN --name cloud-agents
openssl rand -hex 32 | ./node_modules/.bin/wrangler secret put PROFILE_KEY --name cloud-agents   # once; losing it loses saved profiles
```

From a checkout, a production deploy refuses to run when it lacks commits from `origin/main`; `ALLOW_OUTDATED_DEPLOY=1` rolls back on purpose. With Colima on Apple silicon, start it with `--vz-rosetta` and set `docker.features.containerd-snapshotter: false` in `~/.colima/default/colima.yaml`; the containerd store doesn't retry a dropped layer upload ([moby/moby#48214](https://github.com/moby/moby/issues/48214)).

### Building an image before testing

`cloud-agents-images` is a separate Workers Builds project. It watches `build-images` and runs the container, skills and image scripts, not `cf deploy`. It publishes the images for the full live test without moving `main` or `release`. The branch runs code with a registry login. Review its inputs as you would a release.

```sh
git fetch origin build-images
git push --force-with-lease=refs/heads/build-images:$(git rev-parse origin/build-images) origin HEAD:build-images
```

Check **Workers Builds: cloud-agents-images** on that commit. After it succeeds, `npm run test:e2e` uses the published images. An image is named after the contents of its build directory, including the prepared files. A new Chrome version or another change to those inputs needs a new build. The regular release reuses the same images.

### Releasing while agents work

No need to wait for agents to be idle. Our `code_update_strategy` lets a busy Durable Object keep its old code for up to an hour, then restarts it on the new code ([code updates](https://developers.cloudflare.com/durable-objects/deployments/durable-objects-code-updates/)). The agent carries on. Its `bash` commands keep running (`src/lasting-commands.ts`), and so do its sandbox, schedules and jobs. A model answer cut off mid-way is asked for again. A tool call that changes something is not repeated; the agent is told it was interrupted.

Objects can update in either order. `npm run test:e2e` shows the result of `npm run check:rpc` when `origin/release` is available locally, without stopping the live tests. It compares public Durable Object method names against that ref, not signatures or behaviour. Removed methods fail the check because old callers can still need them. New methods are listed because new callers may meet old receivers: a fallback for the missing RPC or a separate release of the receiver covers that interval. To compare two commits directly: `npm run check:rpc -- <before> <after>`.

So new code must read what the previous release stored, and work with the previous sandbox image until a sandbox next starts. Release an upgrade of `@earendil-works/pi-durable` on its own: an older version can't open what a newer one wrote, so it can't be rolled back.

### Test copies

`scripts/test-copy.sh <name>` deploys `cloud-agents-test-<name>` from a checkout. `scripts/test-copy.sh <name> --delete` removes it. If an image is missing, [build it first](#building-an-image-before-testing) or run the first deployment on a machine with Docker and a Cloudflare login. Copies share test-only buckets and can read and change each other's data, so put nothing private there. A copy signed in with `test_copy_login`, or on a Mac with `cloud-agents test-copy-login`, never gets the owner's Claude sign-in. It gets a token for `/model-proxy/` on the live Worker, which adds the sign-in to each request and passes on only Messages and Models (`src/model-proxy.ts`). The token lasts 3 hours or 2,000 requests (agent defaults, not requested), and ends when the copy is signed in again or an agent deletes it. Only agents started in `tmustier/cloud-agents` can sign a copy in. A cloud agent's sandbox can deploy, change or delete any test copy, and your other Workers too (Thomas chose this on 26 December 2026, so agents can remove waste themselves), but not cloud-agents itself: not the live Worker, its copies other than test copies, its container applications, or another Worker's binding to its objects, services or buckets (`src/cloudflare-deploy.ts`). Cloudflare's Workers Builds API refuses account tokens such as this login, so agents read and retry builds with a token of your own user that has only "Workers Builds Configuration: Edit", stored as the secret `CLOUDFLARE_BUILDS_TOKEN` for every agent, added to requests to `api.cloudflare.com/client/v4/accounts/<account>/builds`. Deleting a Worker ends its builds.

## Notes for maintainers

- [Refresh container image inputs](docs/image-inputs.md) (base digests and npm and Python locks).
- `marked-cjk-friendly` is held at 0.1.3 because 0.1.4 breaks bold and italics in `@earendil-works/elanor-markdown` 0.3.0.
- `@earendil-works/pi-roam` has an exact version because `vite.config.ts` uses source files it does not export. Try a Pi session after upgrading it (`npm run dev:pi`).
- `clients/pi-roam/timeline.ts` is a copy of `src/timeline.ts`, as Pi Roam plugins can't import files outside their folder; `npm run check:clients` fails when they differ.
- Unrequested defaults are marked `agent-default` in the code: `rg agent-default`.

## License

MIT. See [LICENSE](LICENSE).
