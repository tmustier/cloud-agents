# cloud-agents

Durable Pi agents on Cloudflare. Start as many as you like from the command line. Each one keeps working when your Mac is closed, and each has its own Linux sandbox for running code.

## How it works

- **Each agent is a Durable Object** (`src/agent.ts`) running [pi-durable](https://www.npmjs.com/package/@earendil-works/pi-durable) through the Agents SDK's `PiHarness`. The transcript, tool calls and queued messages are stored in the object's SQLite before anything happens, so an agent survives restarts and evictions and carries on where it stopped. Agents scale out because each one is its own object.
- **Each agent owns a persistent sandbox container** (`src/sandbox.ts`, image in `container/Dockerfile`). It starts the first time the agent uses a tool. pi-durable's `read`, `write`, `edit` and `bash` tools act inside it through the pi-env daemon, which runs over the container's stdio. The model, the transcript and every credential stay in the Worker. An idle sandbox stops after 30 minutes. `/workspace` is backed up to R2 when a run finishes, when the sandbox stops, and every 10 minutes in between if a file changed. The two latest backups are kept (`workspaces/<owner>/<agentId>/workspace.tar.zst` and `workspace-2.tar.zst`). When a run finishes or the sandbox stops, a Cloudflare container snapshot (`snapshotContainer`) is saved too; the next start restores it, or the R2 backup after an image upgrade or if the snapshot is gone. If a sandbox ends with unsaved work, the agent gets the last backup and its next tool result says so. If a backup can't be restored, the sandbox doesn't start, so nothing overwrites the backup, and the owner gets a Slack message; `cloud-agents use-previous-backup <id>` goes back one backup.
- **Fast starts** (`src/project-snapshots.ts`, `Sandbox.#shareSetup`), off unless `FAST_STARTS=on` in `.env`. When an agent starts in a repository and its `.agents/setup` succeeds, the machine is kept as a container snapshot for that repository and branch before the agent, or anyone, has used it. The next agent there starts from it: it updates the clone and runs setup again only if the branch has a new commit, on top of what is installed, so setup must be safe to repeat. A snapshot is used for 72 hours after its first setup, never with another image, and not after a secret the repository gets was changed. If someone opened a terminal, the desktop or the files in Pi during setup, nothing is kept. `cloud-agents setups` lists what is kept; `cloud-agents setups rm <owner/name>` has the next agent set up a clean machine. An agent's `/run/project/log` says what it started from.
- **Images are kept outside the transcript** (`src/images.ts`). A Durable Object has 128 MB of memory, so each image an agent reads is stored unchanged in its SQLite and streamed into model requests. When a request has no room for them all, the oldest are replaced by a note, and the agent can reopen one with `view_image`. See the [root cause analysis](docs/image-memory-rca.md) for why.
- **Credentials live in one place.** `Control` (`src/control.ts`) is a single Durable Object holding the owner's provider credentials and the list of agents. Agents ask it for a credential when they call a model. A subscription's sign-in is made there too (`src/logins.ts`), from the page or the API, and its tokens are refreshed there, one at a time, so concurrent agents never spend the same refresh token twice.
- **GitHub, egress logging and domain allowlists without tokens in the sandbox.** Every outbound HTTP and HTTPS request from a sandbox is intercepted by the stateless `Egress` entrypoint (`src/egress.ts`), logged to Workers Observability and Control SQLite (`egress_logs`, queryable via `cloud-agents egress`), and checked against an optional per-agent `allowedDomains` policy (`--allow-domain` / `--no-internet`, enforced with `enableInternet: false` so raw sockets are also blocked). For `github.com` and `api.github.com` over HTTPS, `Egress` adds the owner's GitHub token so `git` and `gh` work without the token ever entering the sandbox.
- **A repository's secrets** (`src/secrets.ts`, `src/secret-store.ts`). `Control` keeps them, per repository or for every agent. `Egress` adds a proxy secret to an agent's requests for the hosts it is named for, and hands a sandbox its environment secrets. See [Secrets](#secrets).
- **Swappable outbound Mac/Rex runner backend** (`src/runner.ts`, `src/runner-env.ts`, `cli/runner.ts`). Each user can pair local machines (`cloud-agents runners add mac --save && cloud-agents runner start mac`). The runner daemon opens a single outbound WebSocket to an isolated `Runner` Durable Object (`<owner>:<runnerId>`) using WebSocket Hibernation and epoch fencing, and multiplexes `pi-env serve` sessions over it. Starting an agent with `--target runner:mac` swaps its `ExecutionEnv` from a Linux container to the paired Mac (including local files and `rex`), with zero inbound ports.
- **Multi-user auth and per-owner Control isolation** (`src/directory.ts`, `src/auth.ts`, `src/control.ts`). A lightweight `Directory` DO stores users, SHA-256 hashed bearer tokens, runner tokens, Slack user/thread routing, and short-lived OAuth callback state routing. Every user gets their own isolated `Control` DO (the primary owner stays on `"control"` for zero-downtime compatibility; additional users get `"owner:<id>"`), isolating credentials, OAuth grants, agents, approvals, files, runners and egress logs. The users are one workspace: a member has an email that signs them in to the page (`src/members.ts`, `pagePrincipal` in `src/access.ts`), and an agent's owner may share it with the others to read or to prompt. `src/sharing.ts` is the one place that says what a member may do with another's agent; everything else stays with its owner. See [A workspace](#a-workspace).
- **Connectors over MCP** (`src/connectors.ts`, `src/connector-policy.ts`, `src/egress.ts`). Control owns OAuth sign-in callbacks, token storage, explicit OAuth 2.1 refresh (rediscovering AS metadata and deduplicating concurrent refreshes against rotating refresh tokens), and tool catalog discovery for Linear, Notion, Granola, Monaco and Superhuman, and for any MCP server the owner adds. Each agent connects lazily to MCP servers through the stateless `Egress` entrypoint, which injects the bearer or OAuth token only for the connector's exact origin so credentials never enter the agent and tool calls do not bottleneck on Control. Tools are deferred, so an agent loads only the ones it needs with `tool_search`. Agents can read and make changes in Linear, Notion and Granola without asking. Monaco is read-only. Superhuman can read and draft freely; sending and anything else that reaches other people waits for approval; account administration is not offered.
- **Approvals** (`src/approvals.ts`). A `beforeTool` hook in the harness parks a gated call until the owner approves or refuses those exact arguments, or a day passes (then it is refused). Each approval records `owner` and `requester`, tracks signal delivery so retries or wakes never strand a decision, is sent to the owner as a Slack direct message when a Slack bot is configured, and is listed by `cloud-agents approvals` and on the page.
- **Unified delivery, multi-agent orchestration and fleet view** (`src/protocol.ts`, `src/agent.ts`, `src/control.ts`). Every message (user, peer agent, child result, schedule, webhook) enters through `Agent.deliver()` with `author`, `source`, `owner` and `requester` provenance recorded in the transcript. Agents can start child agents (`agent_start`, returning immediately with async completion wakeups or `wait: true` parked on a durable signal), message peers (`agent_send`), stop subtrees (`agent_stop` / `cloud-agents stop --tree`), and inspect the fleet tree (`agents_list` / `cloud-agents ls`) from Control without waking idle agents. Task-derived request IDs prevent duplicate spawns or sends on replay.
- **File hand-offs through R2** (`send_file`, `read_file_ref`, `cloud-agents files`, `cloud-agents download`). Agents upload sandbox files or inline content to the `cloud-agents-files` R2 bucket, receiving durable file IDs they can pass to other agents or download from the CLI.
- **Changes shown before and after** (`send_file` with `before`). An agent whose work changes what something looks like or does on screen is told to show it: two pictures, or two recordings when it is about movement or several steps, taken alike before and after. The page puts them next to each other under one line that says what they show. Files are served a part at a time when a browser asks (`Range`), which a recording needs to play and seek on a phone.
- **Slack front end and approval buttons** (`src/slack.ts`, `slack-app-manifest.yaml`). `POST /slack/events` and `POST /slack/interactions` verify Slack HMAC signatures and accept DMs, `@mentions`, thread replies, `!ls`, `!approvals`, `!status`, `!stop [--tree]`, and `!steer` from users whose Slack ID is linked with `cloud-agents users add --slack`. Each Slack thread binds to one agent in Control, replies post back into that thread when a run finishes, and approvals render Block Kit cards with **Approve** / **Refuse** buttons. With `alert_owner`, an agent messages its owner directly, for a reminder or anything that cannot wait; replying in that message's thread reaches the agent.
- **How a run ended** (`src/outcome.ts`). When a run ends, one request to a small model turns the task, the last message and the answer into a title (only for an agent nobody named), a status line, whether the owner has to answer, and up to three likely replies. The model is the small one of the maker, and at the provider, that gave the answer (`SMALL_MODELS`), so the conversation goes to nobody new. It may write 1,000 tokens, is tried up to three times if the request fails on the way, and its cost counts towards the agent's. Without such a model, or when it fails, the list shows the answer's first line and counts the agent as waiting for its owner, but Slack stays quiet. `GET /agents` lists the result as `name`, `activity`, `needsYou` and `replies`. A question or a failure stays in `needsYou` until the agent runs again, read or not. An agent is `unread` until `POST /agents/:id/seen` with `{"through": <entry>}` reaches the run's last entry, `saidThrough`; the page sends it as soon as it shows a finished answer, and `{"through": 0}` marks the agent as unread. While an agent runs, `activity` is its current step. `updatedAt` is when the agent last did something; looking at it doesn't change it. A question or failure of an agent the owner started also goes to them in Slack after 15 seconds, unless the page showed it, that run's answer went to a Slack thread, or the agent called `alert_owner` itself. If Slack refuses it for now, it is sent again after a minute, then ever later. A child agent answers to the agent that asked it, so its result is no news.
- **Watchdog** (`src/watchdog.ts`). `/wut`'s watchdog from [vibes](https://github.com/tmustier/vibes), with its questions, notes and timings, in place of a limit on a run's length. While an agent works, a cheap model may look at what it did since the last message, at most every 3 minutes, and only once that took 15 minutes or a tool call has run for 10. The agent hears nothing unless the model finds it stuck: then it gets a note at its next step, at most twice per message. A tool call that the model finds hung is stopped, once per message, and the run goes on. The owner is not alerted; the notes stand in the chat. Calls that wait for an approval, another agent or a time are left alone. The model is GPT-6 Luna, or without a ChatGPT sign-in the small one of the agent's own maker. Its cost counts as the agent's.
- **How far a branch got** (`src/branches.py`, `src/landing.ts`, `src/landings.ts`). The list says what became of an agent's commits from GitHub, not from the agent's last words, which go stale when someone merges later. After a run, and whenever its changes are read, the sandbox names the branches of GitHub repositories that end in a commit made there, and whether GitHub has that commit. Control asks GitHub about each one that was pushed: its pull request, whether the default branch has the commit, and whether the `release` branch has it in a repository with one. `GET /agents` lists the answers as `landings`, each with a `stage` (`unpushed`, `pushed`, `open`, `closed`, `merged` or `released`), its `pull` number and `over`, which is true once nothing more is expected: released, merged where nothing is released separately, or closed. Control asks again until then, less often as a branch gets older (between two minutes and an hour apart), and never for an archived agent. It says nothing of uncommitted files, of repositories elsewhere than GitHub, or of an agent on a runner.
- **Standing instructions** (`src/instructions.ts`). A new agent is told what the Markdown file at `SHARED_INSTRUCTIONS_URL` says (or last said, if it cannot be fetched), then the owner's own part, which `cloud-agents instructions push <file>` stores and `scripts/install-instructions-publisher.sh <file>` keeps current from a Mac. It keeps them for good; later changes reach only later agents. Agents in a sandbox are not given a "Working locally" section.
- **Waking on GitHub** (`src/github-watch.ts`, `src/github-watches.ts`, `src/github-events.ts`). With `github_watch` an agent watches an issue, a pull request or a commit's checks and ends its turn. Control adds a webhook to the repository (its owner's token needs admin there), with its own secret, and removes it with the last watch. Deliveries go to `POST /github/events/<owner>` on the workers.dev address; news then arrives as a message, once each. Only the repository's owner, members, collaborators and apps can wake an agent, and comments with an agent's mark don't. A failed check is news at once, the others when all have finished; commit statuses count as checks. GitHub doesn't retry a delivery that fails, so Control also looks every 10 minutes, which doesn't wake an agent unless there is news. `GET /agents` lists each agent's `watches`; Pi and the page show them, with a way to stop.
- **Skills** (`container/skills.json`, `src/skills.ts`). `scripts/prepare-skills.mjs` fetches the pinned skills at deploy, adds the ones written for cloud agents (`container/own-skills`), the image has them in `/opt/skills` with the programs they use, and every sandbox agent is told their names and descriptions (`src/skills.json`, written by the same script). To update or add one, change the pins and deploy.
- **Waking on failing Workers** (`src/worker-watch.ts`, `src/worker-watches.ts`, `src/cloudflare-events.ts`). With `worker_watch` an agent is woken when a Worker in the owner's Cloudflare account fails, as detected by [Workers Issues](https://developers.cloudflare.com/workers/observability/issues/). To set it up, store a secret with `PUT /credentials/cloudflare-alerts` (`{"type":"api_key","key":"…"}`), add a generic webhook destination in Cloudflare's dashboard for `POST /cloudflare/events/<owner>` on the workers.dev address with that secret, turn on Issues for each Worker (also in its own deploy configuration, or its next deploy turns it off) and add automations that send its issues there: at one occurrence, and on recurrence. Alerts carry the error and its place in the code, not the whole stack trace.
- **Reading failures** (`src/worker-failures.ts`). `worker_failures` shows an agent the failures Cloudflare recorded, with stack traces, logs and the version of the Worker that failed, so it can check a deployed fix. To set it up, create an account API token with only the permission "Workers Observability Read" and store it with `PUT /credentials/cloudflare-observability` (`{"type":"api_key","key":"…"}`). `Control` makes the requests; agents never see the token. This Worker logs what its API answered 500 for, so each cause is a failure of its own there rather than one "HTTP 500"; a 5xx that a site gave an agent's sandbox still counts as this Worker's, as its `Egress` passes the answer on.
- **Schedules** (`src/schedule.ts`, `src/schedules.ts`). With `schedule` an agent does something once, at an interval or at a time of day, and sleeps in between. Each wakes the agent with a message, or first runs a bash script in its sandbox, without a model: what the script prints wakes the agent, nothing printed leaves it asleep, and a failure is told once until it has worked again. A sandbox woken only for a script stops as soon as it ends, saving the workspace if the script changed it. The agent keeps its schedules and runs them from its own alarm; Control has a copy for the list. A schedule whose last message is still unanswered is skipped. Times of day are in `CLOUD_AGENTS_TIME_ZONE` unless the agent says otherwise.
- **Desktop** (`container/desktop/`, `Sandbox.openDesktop`). A sandbox starts a [labwc](https://labwc.github.io) desktop with Chrome the first time its agent or a viewer needs one. The agent drives Chrome with `agent-browser`. A viewer watches and takes over through [Waymote](https://github.com/rockorager/waymote), whose `stream` and `control` WebSockets are `GET /agents/:id/desktop/{stream,control}`. A web page's requests to GitHub never get the owner's credentials (`isFromBrowser`).
- **Portals** (`src/portals.ts`, `src/portal-server.ts`). With `portal` an agent opens a web app it runs in its sandbox for its owner, who sees it beside the chat or in a tab of its own. See [Portals](#portals).
- **Knowledge base** (`container/kb`, `scripts/publish-kb.sh`, `scripts/install-kb-publisher.sh`). A snapshot of the searchable part of a knowledge base repository (`KB_REPO_DIR`) sits in R2. Each sandbox streams it in when it starts, with no network or credential inside the sandbox, so `kb find` and `kb show` work in bash. `publish-kb.sh` checks `origin/main` and uploads only when the revision advances; `install-kb-publisher.sh` installs an hourly macOS LaunchAgent (`<LAUNCHD_LABEL_PREFIX>.cloud-agents-publish-kb`) to keep it current automatically. Images and recordings (`kb media`) are not included.
- **Scheduled jobs** (`src/job.ts`, `src/job-egress.ts`). Scripts that run on a schedule in their own containers, within time and monthly limits. See [Scheduled jobs](#scheduled-jobs).
- **Owners from the start.** Every agent, credential, file, egress log, approval and runner is isolated inside its owner's `Control` DO (`control` for the primary owner, `owner:<id>` for team members). Add users with `cloud-agents users add` and issue per-user tokens with `cloud-agents tokens create`.

## Use it

```sh
npm install
node cli/cloud-agents.ts config https://cloud-agents.<your-subdomain>.workers.dev <API_TOKEN>

node cli/cloud-agents.ts start --wait "Clone <owner>/<repo> and count its files"
node cli/cloud-agents.ts ls
node cli/cloud-agents.ts status <id>
node cli/cloud-agents.ts log <id>
node cli/cloud-agents.ts send --wait <id> "Now do the same for works/"
node cli/cloud-agents.ts send --steer <id> "Stop after the count; no summary"
node cli/cloud-agents.ts abort <id>
```

`--model provider/model` picks the model. The default is `anthropic/claude-opus-5-5` on the owner's Claude subscription. `openai-codex/...` works on a ChatGPT subscription once you are signed in to it, and `opencode-go/...` and `openrouter/...` once their keys are stored.

## Connectors

```sh
cloud-agents connectors                     # state and tool counts
cloud-agents connector-tools                # exactly what agents are offered
cloud-agents connect notion                 # OAuth: prints a sign-in link
cloud-agents connect linear     # prints a sign-in link
cloud-agents connect monaco --key-cmd "security find-generic-password -s pi-mcp-monaco-token -w"
cloud-agents connect superhuman             # OAuth
```

`cloud-agents disconnect <id>` removes a connector's sign-in tokens and stored key.

Add an MCP server of your own beside these, on the page (Settings, Connections, "Add an MCP server") or with:

```sh
cloud-agents connectors add sentry https://mcp.sentry.dev/mcp --description "Sentry issues, errors and traces"
cloud-agents connectors add notes https://notes.example/mcp --auth bearer --access read
cloud-agents connect sentry                 # then as above; disconnect removes it altogether
```

It signs in with OAuth, or with an API key (`--auth bearer`). `--access` says what agents may do there: `read` offers only its tools that read, `write` lets those run and makes every other tool wait for your approval, `open` lets all run. The default is `write` (agent default, not requested). Whether a tool reads is what the server says of it (`readOnlyHint`), or else its name (`isRead` in `src/connector-policy.ts`), so a server that mislabels a tool can get a change past `read` and `write`: add only servers you trust. A running agent has the new tools the next time it wakes. `Control` keeps your additions (`added_connectors`); `Egress` adds a connector's sign-in only to requests for that connector's own origin. There is no Slack connector; approvals wait for `cloud-agents approvals` / `approve` / `refuse` unless a Slack bot and a user Slack ID are configured.

## Approvals

```sh
cloud-agents approvals                      # calls waiting, with their exact arguments
cloud-agents approve <key>                  # a key prefix is enough
cloud-agents refuse <key> "reason"          # the agent sees the reason
```

## Slack front end

Create a Slack app from `slack-app-manifest.yaml` (replace `YOUR-SUBDOMAIN` in its `/slack/events` and `/slack/interactions` URLs with your workers.dev subdomain), install it to the workspace, then upload the Bot User OAuth Token and Signing Secret once (no redeploy needed):

```sh
node cli/cloud-agents.ts slack-config --bot-token xoxb-... --signing-secret ...
```

## Knowledge base

```sh
scripts/publish-kb.sh                       # publish origin/main of KB_REPO_DIR to R2 (no-op if unchanged)
scripts/publish-kb.sh --force               # force republish
scripts/install-kb-publisher.sh             # install hourly macOS LaunchAgent
```

Sandboxes started after a publish get the new snapshot; `/opt/kb/REVISION` says which.

The cloud has its own OAuth grants, separate from Pi's on the Mac. To give a connector its own rules for single tools, as Superhuman has, add it to `CONNECTORS` in `src/connector-policy.ts`, deploy and connect it.

## Credentials

The cloud agents need their own sign-in to each model provider. Refresh tokens rotate, so sharing Pi's token on the Mac would sign one side out.

**On the page**, Settings has it all: sign in to Claude or ChatGPT with a subscription, store an API key for a provider that takes one, and set the GitHub token and any other key. See [Settings](#settings-on-the-page).

**From a terminal**, `cloud-agents login anthropic` and `cloud-agents login openai-codex` sign in by the same steps. A sign-in that pi-ai made in a file can still be uploaded:

```sh
cd ~/.config/cloud-agents
npx @earendil-works/pi-ai@1.11.0 login anthropic     # choose "Copy code login"; writes ./auth.json
node ~/projects/cloud-agents/cli/cloud-agents.ts creds push anthropic
node ~/projects/cloud-agents/cli/cloud-agents.ts creds github    # from `gh auth token`
node ~/projects/cloud-agents/cli/cloud-agents.ts creds           # lists providers, never secrets
```

`GET /logins` lists the providers and which are signed in. `POST /logins` with `{"provider":"anthropic"}` starts a sign-in and answers with its first step: a link to `open`, a `code` to type at the provider, or a question to `ask`. `POST /logins/:id` with `{"answer":"…"}` answers the question, `GET /logins/:id` reads how far it is, and `DELETE` ends it. `Control` runs pi-ai's own flow for the provider and keeps the sign-in it ends with (`src/logins.ts`).

A ChatGPT subscription's models are asked over server-sent events, as a Worker cannot open the provider's WebSocket with the headers it needs (`src/models.ts`).

## Secrets

An agent that runs in a repository, started with `--repo owner/name` or in a project that has one, gets that repository's secrets. A secret set without `--repo` is for every agent. When both have the same name, the repository's counts. Secrets go by the repository an agent works in, not by its project: a secret belongs to the code it is for.

Repositories keep secrets tidy; they are not a wall between agents. Every agent acts for you in all your repositories, and any agent can start a child in any of them, which then gets that repository's secrets. A child started without a repository gets only the ones for every agent.

```sh
cloud-agents secrets set STRIPE_KEY --repo me/shop --host api.stripe.com            # asks for the value
cloud-agents secrets set DATADOG_KEY --host api.datadoghq.eu/api/v2 --header DD-API-KEY
cloud-agents secrets set GITLAB_TOKEN --host gitlab.com --basic oauth2              # git over HTTPS
cloud-agents secrets set SIGNING_KEY --repo me/shop --env --value-cmd "security find-generic-password -s signing -w"
cloud-agents secrets                                                                 # never shows values
cloud-agents secrets rm STRIPE_KEY --repo me/shop
```

The page's Settings list, set and remove them too.

- **With `--host`, an agent can use the secret but not read it.** Prefer this kind. `Egress` adds it outside the sandbox to HTTPS requests to these hosts, on the usual port, and only below the path if you give one. A path that servers could read in two ways, such as one with an encoded slash, doesn't count as below it. In the sandbox a variable of the same name holds a placeholder, so tools that insist on a key work. `*.example.com` covers every subdomain. Name only hosts you trust with the value: a service that echoes request headers shows it to the agent. Web pages in the agent's Chrome don't get it. One named for `github.com` or `api.github.com` takes the place of your own GitHub login there.
- **With `--env`, you trust every agent that gets it with the value itself.** Agents and everything they run, `.agents/setup` included, can read it, print it and send it anywhere, and what they print stays in the transcript. Prefer `--host`. Use this only for tools that must hold the value, such as one that signs requests or opens a database connection. It is kept in memory in the sandbox, not in backups or snapshots, unless a script writes it to a file. Values are not hidden from transcripts.

Setting a secret again changes only what you give: the value (leave the prompt empty to keep it) or the use. Running agents get changes without a restart: proxy secrets within seconds, environment secrets from their next step, except in programs that are already running. If the environment secrets can't be loaded, the agent has none until they can, rather than old ones. An agent whose repository could not be cloned gets only the secrets for every agent. Agents are told the names and uses, never the values, and ask you to set what they lack. Agents on a runner get no secrets; scheduled jobs have their own `credentials`. Secrets belong to the repository's name, so set them again after renaming it.

The rest of what Amp keeps in project settings lives in the repository: `.agents/setup` and `.agents/resume` prepare the machine, and `AGENTS.md` says how to ship. An agent starts at GitHub's default branch, or at the one in `--repo owner/name@branch`.

## Multi-user & paired runners

```sh
cloud-agents whoami
cloud-agents users add alice --name "Alice" --email alice@example.com --slack U01234567
cloud-agents tokens create --owner alice --label laptop

cloud-agents runners add mac --cwd ~/projects --save
cloud-agents runner start mac                     # or scripts/install-mac-runner.sh mac ~/projects
cloud-agents start --target runner:mac --wait "Check git status across ~/projects"

cloud-agents start --allow-domain github.com --allow-domain api.github.com --wait "Check GitHub access"
cloud-agents egress                               # inspect allowed/blocked sandbox egress
```

### Projects

A project is a named group of your agents: a heading in your list. It may have a repository, and then an agent started in it starts in that repository; it need not have one. Starting an agent in a repository that no project has makes a project for it, named after the repository, so nothing has to be set up first.

```sh
cloud-agents projects                                   # name, repository, sharing, agents
cloud-agents projects add "Australia 2026"              # one without a repository
cloud-agents projects add Site --repo me/website --sharing view
cloud-agents projects set Site --name Website --repo none
cloud-agents projects rm Website                        # its agents stay as they are, in no project
cloud-agents start --project "Australia 2026" "Find flights to Sydney"
cloud-agents mv <agent> "Australia 2026"                # or none
```

On the page: the picker under the message box of New agent lists your projects, then the repositories that no project has, and "New project…". To start one straight in a project, press the + beside its heading in the list, drag the list's + onto the project, or pick "New agent in …" in ⌘K; `/new?project=<id>` does the same as an address. An agent's menu has "Put in a project". Settings → Projects names a project anew, gives it a repository, shares it and removes it.

- An agent that another agent started is in that agent's project, whatever repository it works in, and moving one moves the agent that started it and everything below.
- A moved agent is then shared as a new agent there would be: as the project says, or else as the workspace does. Moving one out of a shared project to none makes it private where the workspace's default is.
- Projects are each member's own. Another member sees a shared agent's project by name, and nothing else of the project.
- `POST /agents` takes `project` (an id from `GET /projects`); without `repo` the agent starts in the project's repository. `POST /agents/:id/project` with `{"project":"<id>"}` or `null` moves one. `POST /projects`, `PUT /projects/:id` and `DELETE /projects/:id` take and change `name`, `repo` and `sharing`.
- Up to 26 December 2026 a project was the repository an agent started in. Each of those became a project of that name the first time its owner's `Control` ran the new code, with the sharing set for it.

### A workspace

The users of a deployment are one workspace. Each has their own `Control`, so sign-ins, keys, connections, secrets, approvals and cost stay personal. What they can share is an agent.

```sh
cloud-agents workspace                            # the members, and how new agents are shared
cloud-agents workspace sharing view               # admins: private (the default), view or prompt
cloud-agents share <id> prompt                    # your agent, and those it started: private, view or prompt
cloud-agents projects set Trip --sharing view     # your agents in one project, those there and each new one
cloud-agents projects set Trip --sharing default  # new ones in it follow the workspace again
cloud-agents ls --shared                          # yours and those other members shared
```

**Who you are on the page.** Cloudflare Access proves an email. A member with that email (`users add --email`, or Settings → Workspace) is that member, with their role. An email in `ACCESS_EMAILS` that no member has is the deployment's owner, as an admin. Anyone else is refused, and so is a disabled member. Access's own policy must admit the email too; that is set in Cloudflare, not here. An API token is its user's, as before.

**Sharing an agent.** Its owner chooses, on the page under ⋯ or with `cloud-agents share`:

|                                                                                                                                                | Its owner | Member, `prompt` | Member, `view` |
| ---------------------------------------------------------------------------------------------------------------------------------------------- | --------- | ---------------- | -------------- |
| See it in the list, read it, the files in it, its changes and cost                                                                             | yes       | yes              | yes            |
| Send a message with files, stop the current run, list its machine’s files                                                                      | yes       | yes              | no             |
| Approve what it asks, Desktop, Terminal, rename, model, compact, archive, stop it and its agents, schedules, watches, pin, mark as read, share | yes       | no               | no             |

An agent shared to `prompt` works for a member as it does for its owner: with the owner's sign-ins, on the owner's machine and at the owner's cost. The page says so before the owner chooses it. A member's message is delivered with the agent's owner as `owner` and the member as `requester` and `author`; the model sees `[source=user author=<member> requester=<member>]` above it, and the page shows the member's name. A file a member attaches is kept with the agent's owner (`POST /files?name=…&agent=<id>`), and a member reads a file of the conversation with `GET /files/<file>?agent=<id>`.

A change of sharing applies to the agents that agent started, and agents it starts later are shared as it is. An agent nobody's agent started gets the workspace's default, `private` until an admin changes it; agents that exist when the default changes stay as they are. Sharing has no time limit (agent default, not requested).

**A project's agents.** A member can say how the agents in one of their projects are shared (Settings → Projects → Change, `cloud-agents projects set <name> --sharing view`, or `PUT /projects/<id>` with `{"sharing":"view"}`). That applies at once to the agents in it and to each one that starts there or is moved there later, in place of the workspace's default. `{"sharing":null}` lets new ones follow the workspace again and changes no agent. It is each member's own setting, as projects are. An agent can still be shared differently from its menu afterwards.

`GET /agents?shared=1` adds the agents other members shared, each with its `owner` and with `access` saying `view` or `prompt`; without `shared=1` the list is your own, so that older clients see what they did. `GET /workspace` gives any member the members and the default; `PUT /workspace` and `/users` are for admins. `Directory` only remembers which members share anything, and each agent's sharing is on its row in its owner's `Control`.

Not shared with an agent: its owner's approvals, unread marks and pins. Search, Slack and an agent's own tools (`agents_list`, `agent_send`) reach your own agents only. A disabled member's agents are shown to nobody. Admins cannot open private agents, and there is no link for people outside the workspace.

### A sandbox browsing from home

`--share-network` is an opt-in on the existing paired runner. Unlike `--target runner:mac`, this keeps commands and Chrome in Linux. Only share a computer you trust. The runner can see ordinary routed HTTP requests, including cookies. For Desktop Chrome HTTPS it sees the destination and encrypted bytes, not the page or cookies.

```sh
cloud-agents runner start mac --share-network
cloud-agents start --network on "Look up train times"
cloud-agents network <agent>          # current setting and available sharing runners
cloud-agents network <agent> mac      # require this runner; fail if unavailable
cloud-agents network <agent> off
```

Routing starts off. `on` uses an available sharing runner, otherwise the cloud. `GET /agents/:id/network` reads it; `PUT` takes `{"route":"on"}` with `on`, `off` or a runner ID. The agent can change it with `network_route`, so this is not an owner-enforced firewall. The sandbox allowlist still applies. The runner checks DNS and connects only to a checked public IP.

With routing off, Desktop Chrome starts and browses without a local proxy. Turning routing on or off briefly closes Chrome and reopens it with the same profile and last session. Tabs reload; unsaved input and downloads may be lost. The desktop stays open. Changing between routed settings closes connections without restarting Chrome. Reapplying a settled setting leaves them open.

When routed, Desktop Chrome speaks HTTPS directly to sites through a CONNECT tunnel. Restart an old runner with the updated CLI and `--share-network` (look for `network,connect` in `cloud-agents runners`) and start a fresh sandbox. Only CONNECTs through a sharing runner are restricted to ports 80 and 443. With routing off or `on` without a tunnel-capable runner, Chrome uses the ordinary sandbox ports. A required runner that is unavailable returns 503. If the local proxy stops, HTTPS fails rather than switching to a direct connection. Opening Desktop again restarts the proxy. `cloud-agents egress <agent>` reports CONNECT hosts, ports and total encrypted bytes when connections close. A CONNECT 200 means the socket opened, not that the site returned 200. The allowlist checks the CONNECT destination, not paths or other requests inside the encrypted connection.

Plain HTTP and tools such as curl and git keep the request-by-request relay. It streams both ways and sends redirects back for a fresh check. Outside the tunnel, WebSocket upgrades and requests with platform-injected credentials go directly in best-effort mode and fail in required mode. This isn't a VPN for other protocols or sandbox loopback. See the [manual check and trial results](docs/overnight/homenet/README.md).

### Saved Chrome sign-ins

```sh
cloud-agents profiles create Travel
cloud-agents profiles
cloud-agents start --profile Travel "Open the site and let me sign in on Desktop"
cloud-agents stop-sandbox <agent>    # close Chrome and save before another sandbox uses it
cloud-agents profile <agent> Travel  # choose for an existing stopped sandbox
cloud-agents profile <agent> --none
cloud-agents profiles delete Travel
```

Only the owner chooses a profile. **Anything running in that sandbox can use those accounts.** Names use 3–32 letters, digits or hyphens and match without regard to case. Profiles save cookies, saved logins, local storage and IndexedDB, not open tabs. Control encrypts them with AES-GCM before writing to R2, separately from workspace backups. Each save authenticates the owner and profile ID. The sandbox receives only the selected profile, never the encryption key. With a profile selected the sandbox uses the workspace archive instead of a whole-machine snapshot, so installations outside the workspace don't survive a restart.

Every sandbox is denied HTTP(S) and browser CONNECT requests to this deployment's page (`CLOUD_AGENTS_DOMAIN`) and Access team domain (`ACCESS_TEAM_DOMAIN`), even with no profile, routing off or an unrestricted allowlist. This prevents a normal browser sign-in to the service that controls it. The sandbox's profile packer also removes Access cookies from Chrome's cookie store. Control encrypts the supplied archive without inspecting its contents: it cannot guarantee removal of data manually imported or hidden by a modified packer.

A sandbox loads the profile on startup, before Chrome can open. Saves run every two minutes while active, at `checkpoint-sandbox` and on explicit stop. A profile save failure returns a warning without blocking the workspace backup. Chrome can buffer writes and abrupt termination may lose recent changes. No live synchronization: last save wins. Deleting a profile erases its saved data and prevents further saves, but cannot revoke sessions already loaded in running sandboxes. Stop those first. The token API exposes `GET`/`POST /profiles` (`{"name":"Travel"}`), `DELETE /profiles/Travel`, `GET`/`PUT /agents/:id/profile` (`{"profile":"Travel"}` or `{"profile":null}` for no profile), and `profile` and `network` on `POST /agents`.

## Scheduled jobs

A job runs a command on a schedule in a container of its own (`src/job.ts`, image in `container-jobs/`). No agent is involved, though a script may call a model through Pi, which the image has. Use one for work that is a script, and an agent for work that needs judgement.

```sh
cloud-agents jobs                           # last run, next run and hours this month
cloud-agents jobs push jobs.json            # create or update the jobs in a file: { "<name>": { ... } }
cloud-agents jobs run <name>                # run now, also when it is off
cloud-agents jobs log <name> [runId]
cloud-agents jobs show <name>
```

`src/job-spec.ts` describes the settings. A job is off until `enabled` is true. It must have a limit for one run (`maxMinutes`) and for a month (`maxHoursPerMonth`), which bound what it can cost. Runs of one job never overlap. A run that Cloudflare cuts short is tried again once, so a command must be safe to repeat.

The container reaches only `allowedDomains`. For hosts in `credentials`, `JobEgress` (`src/job-egress.ts`) adds the credential on the way out and refuses other paths, so the container never holds it. An `s3` credential is stored as `<access key id>:<secret>`; give the job's S3 client any placeholder key. `cloud-agents creds push <name> --from <file>` stores one. A `chatgpt` credential is a ChatGPT sign-in made for the cloud (in the page's Settings, or `pi-ai login openai-codex`, then `cloud-agents creds push openai-codex`), the same one agents use for its models; do not copy one from another machine, because renewing it in one place signs the other out. Pi in the container needs a placeholder token that names any account.

With `keepDisk`, a run starts with the disk the last successful run left, and otherwise with an empty one. Use it for a job that would spend its time fetching the same things again. The disk is empty again after a failed run, after a week, or when the jobs image changes. `sync-repo <url> <folder>` in the image works with either: it updates the folder to the latest `main` if it can and clones it if not, throwing away anything there that was not pushed.

### Wait for a usage limit to reset

If a command can save its progress and run again safely, it can ask the scheduler to wait. First check that `JOB_RETRY_AT_MS_FILE` is set. Only enabled jobs get this variable. Write the earliest retry time to that file as decimal Unix milliseconds, with an optional newline. The time must be after this run started and before the year 10000. Exit 79 only after saving and publishing the work. A missing or invalid time, a disabled job or any other error exit cannot request a retry.

The job shows as `deferred` with its next start time. The container stops. The wait uses no container hours and replaces any scheduled starts before the retry. The scheduler starts the current command afresh, checks its monthly budget and then returns to the normal schedule. Save progress outside the container. A retry cannot rely on the disk from a deferred run.

Updating an enabled job keeps its retry. To cancel the retry and go back to the normal schedule, run `cloud-agents jobs stop <name>`. You can then start a run manually. Switching the job off also cancels the retry. Cancel any pending retries before rolling back to a Worker that does not understand them.

### Get alerts without leaving a computer on

Link your Slack account and set up the Slack bot first. Use the same file you use to push jobs:

```sh
cloud-agents jobs watch jobs.json
cloud-agents jobs watches
```

The first command watches each job marked `enabled: true`. It does not start jobs or change schedules. Repeat it after adding jobs. It keeps existing watches and their place in the run history. Omitting, disabling or deleting a job does not retire its watch.

The owner's Control object checks each job every 10 minutes. It sends you a Slack message for failures, including those followed by success, and warns if results have disappeared. It also reports missing or disabled jobs, missing start times, starts over 30 minutes late and runs past their deadline. It ignores deliberate stops. After 3 failed attempts to read a job, it reports that it cannot check it. It repeats outstanding problems after 6 hours.

`jobs watches` shows the last check, the last completed run, problems and messages awaiting delivery. Checks continue while Slack is unavailable. Messages can repeat if delivery succeeds just before the Worker stops.

To detect a silent watch, check that `CLOUD_AGENTS_OWNER` in `.env` matches `cloud-agents whoami`. After the first complete check, run this once:

```sh
scripts/alerts.sh --job-watch <email>...
```

Cloudflare checks the Worker's logs every 5 minutes. It emails you if it finds no complete check of any job in 30 minutes. One alert covers all jobs, as Cloudflare allows an account 5 of this kind, so it does not notice when only one job goes unchecked; Slack reports a job that cannot be read. Reporting a failed job counts as a complete check. A failed read or an undelivered message does not. This monitor needs Cloudflare's logs and notifications to work. It does not test access to the public API.

To retire a watch, check for unsent messages first. Then run `cloud-agents jobs unwatch <name>`. If it was the last one, first remove the email alert in Cloudflare. This discards any remaining notices and leaves the job alone.

## Changes

`cloud-agents diff <id>` (`GET /agents/:id/changes`) shows what an agent changed in `/workspace`. For each Git repository that is everything since the agent's first own commit, together with uncommitted and untracked files, so it still shows work the agent has pushed. Files outside any repository are listed too. The changes are recorded after every run and whenever the sandbox stops, so reading them never wakes a sandbox; a running sandbox is read directly. Long diffs are left out, and work outside `/workspace` or on a runner is not covered.

## Terminal

`cloud-agents shell <id>` opens a shell in the agent's sandbox, waking it if it sleeps. The shell is the same machine and files the agent works with, and the agent can keep working beside it. It outlives a lost connection by 15 minutes, shows one viewer at a time (the newest), and what it changes in `/workspace` is saved when you leave. Agents on a runner have none: open a terminal on that machine.

`GET /agents/:id/terminal?cols=80&rows=24` is the WebSocket behind it; `src/terminal.ts` describes its messages.

## Archive

`cloud-agents archive <id>` (`POST /agents/:id/archive`) hides an agent and the agents it started. Nothing is deleted. It is refused while one of them is running or waiting for an approval. A new message brings that agent back by itself, and `cloud-agents restore <id>` brings the whole group back. Agents can do the same with `agent_archive`, when their owner or their task asks for it. An agent that archives itself leaves the list once its turn has ended, unless the turn failed, asks its owner something or was followed by another message. Archiving ends an agent's schedules and watches, and restoring it doesn't bring them back. An agent is archived by itself, with those it started, once all of them have been read and have neither done anything nor been looked at for seven days. One that is pinned, has a schedule, a watch or an open portal, or has a branch that is not yet as far as it can get (agent default, not requested) stays. `cloud-agents ls --all` (`GET /agents?all=1`) includes archived agents.

## Checks and tests

```sh
npm run check                                   # cf workers types + Vite+ fmt, type-aware oxlint, tsc
npm run check:specs                             # model-check TLA+ state machines in specs/ via everystate
npm test                                        # fast unit tests (Vitest via Vite+)
npm run test:offline                            # the Worker and its page on this machine, with a stand-in model
npm run test:e2e                                # deploys a disposable test Worker, runs real agents, deletes it
npm run test:e2e:smoke                          # page or documentation only; see AGENTS.md
```

`npm run test:offline` takes under two minutes and needs Chrome, but no Docker, Cloudflare or model. See [Local development](#local-development) for what it stands in for.

`.github/workflows/checks.yml` runs all of these except the e2e tests for every pull request and for `main`, and builds both images without pushing them. It has no secrets. A cloud agent can run the e2e tests in its own sandbox: see [docs/overnight/devloop/e2e.md](docs/overnight/devloop/e2e.md).

The e2e run reads an Anthropic login from `~/.config/cloud-agents/trial-auth.json`, renewing it there when it is about to expire, and the GitHub token from `gh auth token`. It deletes the test Worker and its containers afterwards. Content-addressed images are shared with other deployments.

## Web page

The Worker serves a page for phones and browsers (`web/`): every agent, its live chat, sending with files and pictures, choosing the model and thinking level, stopping, starting, renaming, compacting, archiving, approving, and changed files with comments on their lines. It needs neither Pi nor a Mac that is awake. The list puts what needs you first, then pinned agents and those at work, then one group for each repository, then **Shared with you**: the agents other members shared, each with its owner's name. One shared to read has a line in place of the message box that says whose it is.

⌘K (Ctrl+K elsewhere), or the search above the list, finds agents by name, by task and by what was said in them, and runs actions: ⌥⏎ starts an agent, ⇧⌥⏎ starts one in the project of the agent that is open, ⌃⌥↑ and ⌃⌥↓ go through the list, ⇧⌘E archives. While a message is being written, or in another field or dialog, only ⌘K acts. Each owner has an index in a Durable Object of its own (`src/said.ts`, `searchNameForOwner`), so it can never fill the storage of `Control`: messages and answers, without tool output, added when a run ends. It can be made again from the transcripts. An agent that has not run since this was added joins the index when it is next opened or `cloud-agents status <id>` reads it.

Usage shows tokens and cost by day, model and agent, from what each agent reports to `Control` (`src/usage.ts`), beginning when this was first deployed. Costs are at list price. Press a day to see it alone, then another to see the days between; press a project to see only its agents. An agent's row includes the agents it started. The Project table goes by the project an agent is kept in, and an agent in none counts towards the project of the one that started it.

Usage also shows what the Cloudflare account cost (`src/cloudflare-costs.ts`): agents' sandboxes and Durable Objects, jobs' containers, other containers, Workers, Workers Builds, R2 and D1, at list price, from Cloudflare's GraphQL analytics, in days of UTC. A container's instance has the id of the Durable Object that runs it, and Durable Objects are named after their agent or `<owner>:<job>`, which is how a container's cost reaches its agent or job. Containers of test copies count as other containers, and the rest of the account's costs, other Workers' included, as account-wide. It also says what Cloudflare's bill for the calendar month comes to so far: the $5 plan and what went past the usage it includes. Cloudflare keeps these figures for about a month, so Control reads them when Usage opens and every 6 hours while agents work, and keeps them. To set it up, create an account API token with only the permission "Account Analytics Read" and store it as the key `cloudflare-analytics`, in the page's Settings or with `cloud-agents creds key cloudflare-analytics`. Workers Logs and Cloudflare's other products are not counted. The model picker shows what is left of a Claude subscription, from headers that Anthropic sends with each answer but does not document; it shows nothing when they are missing.

One row above the message box offers the likely replies, **Ship** and **Review**; swipe it sideways when it is longer than the screen. Yes and No are sent at once; any other reply goes into the message box first, as a model wrote it. Ship asks the agent to follow `.agents/ship.md` in the repository, or without one to open a pull request and watch its checks. The lines added and removed are beside the agent's name and open Changes.

On a phone the chat gets nearly all of the screen. The message box is one line until you write more, and the row above it steps aside while you write. How full the model's context is, the cost and the model are one line under the agent's name; press it, or ⋯, for a sheet with the model, the thinking levels, the figures, Desktop, Changes and the rest. What the agent waits for on GitHub, its schedules and its open portals stand at the end of the chat. When the agent asks nothing and another one has news, the end of the row offers **Next** with its name, and the number beside the back arrow counts all with news. New agent is the round button at the bottom of the list, and an approval there shows its arguments on two lines until you ask for all of it. An agent in the list that asks something a Yes or a No answers has both under its line, to answer it without opening it. The agents an agent started are behind one line under it ("5 agents · 1 working") until you press it, and then take one line each.

The list has a group for each repository, and an agent stays in its group whatever it does. Its state is the mark in front of its name: **?** it asks something or waits for approval, **!** it failed, a dot you haven't read its answer, a turning ring it works, a tick it is done. An unread name is bold too. In a group those that need you come first, then unread ones, those at work and the rest; among equals the one you wrote to last. The agent on screen keeps its place while it is open. **Needs you**, **Unread** and **Working** above the list show only those, of every repository. An agent that asks or failed keeps its mark until it runs again or is archived, also after you read it. One that committed to a branch has how far that got in front of its line ("PR 12 open", "PR 12 merged, not released", "PR 12 released", "On review-26, not merged", "Not pushed"), counting the agents it started. Once every branch is as far as it can get, nothing is unread and nothing will wake it, it is done. Done agents, and those that neither did anything nor were looked at for three days, are behind one line at the end of their group, where **Archive done** archives the done ones. The chat of a done agent offers **Archive**, which also goes on to the next agent with news. An agent without commits never gets a tick: you archive it, or it is archived seven days after you last looked at it.

The bell in the list's bar turns notifications on for the browser or installed page it is pressed in (`web/notifications.tsx`, `web/public/notifications.js`, `src/web-push.ts`). That device then gets what the owner is told in Slack, with or without Slack: an agent's question or failure, a call that waits for approval, and what an agent sends with `alert_owner`. The notification has the agent's name and one line, and pressing it opens the agent. On an iPhone or iPad this needs the page on the Home Screen. `Control` makes the key browsers subscribe with the first time one asks, keeps its private half with the credentials, and sends each message itself, encrypted for that browser (RFC 8291) and signed (RFC 8292). It takes only subscriptions at the push services of Chrome, Safari, Firefox and Edge, and drops one when its service says it is gone. Turning it on sends a first notification; if that fails, the device is not kept. `GET /push` gives the key, `POST /push` adds a subscription and `POST /push/remove` takes one away.

Swipes, on a touch screen: to the right on a chat, or on Changes, Desktop's bar, Usage, Settings or New agent, goes back, and the list shows under a chat as it leaves. Not from the screen's edges, which are the browser's own, nor on the message box, a block of code or anything else that scrolls sideways. In the list, a row swiped to the left shows **Pin** and, when the agent and those it started are at rest, **Archive**; swiped to the right it is marked as read or unread.

A message shows in the chat the moment it is sent, greyed until the Worker has it; messages go one after the other, in the order you sent them. If sending fails, the message is back in the message box with the reason, also when you have left the chat meanwhile. A chat opened before shows at once as it was, without what was being written then, and is brought up to date; the newest unread ones are read ahead (4 at most, agent default, not requested).

**What you write and have not sent is kept on the Worker** (`src/drafts.ts`, `web/draft.ts`), per person and agent, so a draft begun on the phone is in the message box on the desk too. The page gives it to the Worker 0.7 seconds after you stop writing (agent default, not requested) and when it is put away, and the Worker forgets it with the message it became. `GET /drafts/:agent` reads one and `POST` keeps the newer of two; `new` is the one for a new agent.

**Nothing you or an agent wrote stays on a device beyond the sign-in.** For as long as a tab or the installed page is open it holds the list, the drafts and, in memory, the chats (`sessionStorage`); closing it drops them. When the Worker says the sign-in has ended, the page forgets the list, the chats and every draft the Worker has, and takes away the notifications that show. A draft the Worker could not be given stays in that tab until it can. The Worker's answers are marked `no-store`, pictures and files included, so the browser's cache keeps none. For good (`localStorage`) a device keeps only the model picked last and, under marks that tell nothing, which groups are folded and which repository was picked last. A device with notifications tells the Worker on each visit until when it is signed in; after that the Worker tells it only "An agent has something for you. Sign in to see it.", without a name or a line, until it is signed in again. Someone who was disabled gets none. Two things the page can't undo: the browser's history has the addresses and names of the agents you opened, and a file you downloaded is yours.

### Settings on the page

The gear above the list opens Settings (`/settings`, `web/settings*.tsx`), made for a phone:

- **Models.** Sign in to Claude or ChatGPT with a subscription, without a terminal: the page shows the provider's link and, for Claude, a field for the code it ends on; for ChatGPT, a code to type at OpenAI, after which the page goes on by itself. If codes are switched off for a ChatGPT account, "Use a link instead" signs in with a link whose last address is pasted back. OpenRouter and OpenCode Go take an API key. A sign-in in progress lives in the Worker's memory for up to 20 minutes (agent default, not requested); if the Worker restarts meanwhile, the page says so and you start again.
- **GitHub and other keys.** The token agents use GitHub with, and any other key `PUT /credentials/<name>` stores, such as `slack-bot` or `cloudflare-observability`.
- **Connections.** Connect, reconnect and disconnect each connector. One that signs in with OAuth gives a link; one with an API key asks for it. "Add an MCP server" adds one of your own: its address, how to sign in, and whether agents only read there, ask first or change without asking.
- **Secrets.** For every agent or for one repository, added to requests to the hosts you name or put in the environment, as with `cloud-agents secrets`.
- **Workspace.** The members with their role and email. An admin adds a member (id, name, email, role), changes or disables one, and chooses how new agents are shared. See [A workspace](#a-workspace).

Values go in and are never shown again: the lists have names, kinds and dates.

`node scripts/preview-page.mjs [port]` builds the page and serves it with invented agents, without Docker or Cloudflare.
Open the address it prints; its data is at the top of the script, and a call it has no answer for says so on the page.

In a chat, a finished turn folds to one line ("Worked for 4 minutes") between your message and the last answer. Files from `send_file`, pictures and started agents stay in view; so agents are told to make their last message stand on its own. So do two files sent as before and after: **Before** and **After** next to each other, or one above the other when they are strips, or on a phone when they are wider than tall. A picture opens large with the other one a step away, and two recordings play together. A recording from `send_file` plays in the chat. News from GitHub or Cloudflare and schedules' wake-ups are one grey line each. The link button on a message copies its address.

Put it on your own domain behind a [Cloudflare Access](https://developers.cloudflare.com/cloudflare-one/access-controls/applications/http-apps/self-hosted-public-app/) application, then set `CLOUD_AGENTS_DOMAIN`, `ACCESS_TEAM_DOMAIN`, `ACCESS_AUD` and `ACCESS_EMAILS` in `.env` and deploy. The Worker checks the token Access signed on every request. Who signs in is the member with that email, or `OWNER` for an email in `ACCESS_EMAILS` that no member has ([A workspace](#a-workspace)). They act on their agents and those shared with them, the calls their agents ask approval for, and their own sign-ins, keys, connections and secrets; an admin also on the members and the default for sharing (`webRefusal` in `src/web.ts`). That login cannot reach tokens, runners, jobs, terminals or logs, and no call gives it a stored value back. A change must come from the page's own origin. Without these settings nobody can sign in to the page.

### Portals

An agent's app gets an address of its own, `<agent id>-<port>.<PORTAL_DOMAIN>`. Each open portal is a chip at the end of the chat, which opens the app beside the chat on a wide screen and over it on a phone. Portals are their owner's alone: someone an agent is shared with neither sees nor opens them. The agent gives the command that starts it, which the Worker runs again when you open the portal and nothing listens, for example after the sandbox slept. Only opening or reloading a page wakes a sandbox: what a forgotten tab asks for by itself doesn't. Portals last until you or the agent close them, or until the agent is stopped or archived; that also ends open connections. Without `PORTAL_DOMAIN` agents have no `portal` tool and nothing else changes. To switch portals off again, deploy with `PORTAL_DOMAIN=off`, in `.env` or the build's variables: open ones can't be reached from then on, and those of agents that are stopped or archived meanwhile stay closed when a domain returns.

The Worker signs you in: a portal without a session sends the browser to `/portal/<agent id>/<port>` on the page's domain, behind Access, which sends it on with a ticket that is good for one minute and one portal. The browser trades it at `signin.<PORTAL_DOMAIN>`, where no app ever answers, for a cookie that opens that portal alone. No app gets such a cookie, a token of this service or anything about you. An app sees requests as if made to `http://localhost:<port>`, with any login of its own.

To set it up, in the same Cloudflare account as the Worker:

1. Take a domain that is used for nothing else, such as `my-portals.dev`. A deploy refuses one that shares its registered domain with the page (`scripts/portal-domain.ts`): a browser lets names under one registered domain set cookies for each other.
2. Add one DNS record there: `AAAA`, name `*`, content `100::`, proxied. The free certificate covers it. For a deeper name, such as `portals.example.dev`, the record is `*.portals` and it needs an [advanced certificate](https://developers.cloudflare.com/ssl/edge-certificates/advanced-certificate-manager/) for `*.portals.example.dev`.
3. Set `PORTAL_DOMAIN` in `.env`, beside `CLOUD_AGENTS_DOMAIN` and the `ACCESS_` settings, and deploy once from that checkout. The deploy adds the route `*.<PORTAL_DOMAIN>/*`, so its API token needs to edit Workers routes in that zone.
4. Leave Access off that domain, as the Worker signs you in there. Access can't sign you in inside the page, and an app's own requests would fail.

`marked-cjk-friendly` is held at 0.1.3 because 0.1.4 breaks bold and italics in `@earendil-works/elanor-markdown` 0.3.0.

## Pi Roam client

`clients/pi-roam` is a [Pi Roam](https://pi.dev) plugin that starts agents from Pi's own start screen and shows each one as a Pi session, on this Mac or a phone. It has its own dependencies and checks; see its [README](clients/pi-roam/README.md).

Pi's own agents and other plugins can use it too: agents in Pi's sessions get tools that list, start, message and stop cloud agents, and a plugin of your own draws them wherever Pi has room, from the plugin's contract. [Building on Cloud agents](clients/pi-roam/docs/extending.md) says how, for people and for the agents Pi asks to do it.

The phone page follows `GET /agents/:id/stream`: server-sent events that start with a snapshot of the newest entries and then send each change. `GET /agents/:id/entries?through=N` pages back through older entries, and `GET /agents/:id/entries/:entryId` returns one entry without shortened tool text. The event types are in `src/timeline.ts`, which the plugin, whose message rows the page shares, keeps a copy of because Pi Roam plugins cannot import files outside their folder. `npm run check:clients` fails when the two differ.

### Pi sessions

A Pi session started on the plugin's Cloud machine is an ordinary agent with the session's id. `GET /sessions/:id/connect` (WebSocket) makes the agent on first use and serves Pi Roam's own session protocol from it (`src/pi-session/`), so Pi's coding chat follows and steers it. The agent keeps working when Pi disconnects. It uses the model picked in Pi, through the credentials stored here; a model whose provider is not set up here is refused.

A session can also show an agent started elsewhere: `GET /sessions/:id/connect?agent=<agent id>`. The agent keeps its model, history and files. Its folder becomes `/cloud/agents/<agent id>`: a link to `/workspace` at first, and the real folder from the next fresh sandbox. The model can be changed in Pi or through `POST /agents/:id/settings`; the last change counts, and Pi is told of one made elsewhere.

`GET /agents/:id/machine?token=<32 hex characters>` (WebSocket), or `/sessions/:id/machine` for a session whose agent may not exist yet, wakes the agent's sandbox and connects to a `pi-env` server in it, which Pi's Files, Changes and Terminals views use. `src/machine.ts` relays it. The session works in `/cloud/scratch/<session id>`, and `/workspace` links there.

This runs parts of Pi Roam that it does not export: `vite.config.ts` resolves `pi-roam-plugins/*` to the source files in the `@earendil-works/pi-roam` package, which is why its version is exact. Test a session after changing it: `npm run dev:pi` gives one without a deploy, and `npm run test:offline` checks that the Worker answers Pi at all.

## Settings

Copy `.env.example` to `.env` (untracked) and fill it in. `CLOUDFLARE_ACCOUNT_ID` and `CLOUD_AGENTS_OWNER` are required: deploys refuse to run without them, and the e2e test reads them to find the account and its workers.dev subdomain. `KB_REPO_DIR` and `LAUNCHD_LABEL_PREFIX` are optional.

## Deploy

Release by moving the `release` branch to a commit on `main`. Cloudflare Workers Builds then runs `npm run deploy` for that commit, with its own Cloudflare login and Docker, so the machine that releases needs neither:

```sh
gh api -X PATCH repos/<owner>/cloud-agents/git/refs/heads/release -f sha=<commit on main> -F force=false
```

The "Workers Builds: cloud-agents" check on that commit reports how it went, and its summary names the Worker version. To go back, move `release` to the earlier commit (`-F force=true`, on that branch only). A build has no `.env`: it releases with the settings the live Worker has (`scripts/live-settings.mjs`), and a deploy that would clear one of them refuses to run (`scripts/check-settings.mjs`). To change a setting, deploy once from a checkout whose `.env` has it.

Each image is named after everything that goes into it (`scripts/images.mjs`). A release reuses an image that is already in Cloudflare's registry, which takes about a minute, and builds one only when its contents changed, which takes about six more. A sandbox is replaced only when its image changed, so a new Chrome release or pi-env daemon gives every agent a new machine at the next release.

`npm run deploy` also works from a checkout, with Wrangler signed in. Docker must then be running if an image has to be built. With Colima on Apple silicon, start it with `--vz-rosetta`, because the image is amd64 and package installs crash under plain emulation. Also set `docker.features.containerd-snapshotter: false` in `~/.colima/default/colima.yaml`. The containerd image store does not retry a layer upload whose connection drops ([moby/moby#48214](https://github.com/moby/moby/issues/48214)), so one reset fails the whole deploy. The classic store retries each layer.

```sh
npm run deploy                                  # scripts/deploy.sh
printf '%s' "$TOKEN" | npx wrangler secret put API_TOKEN --name cloud-agents
```

To enable saved Chrome profiles, set a unique secret **once** for the live Worker. Without it profiles are disabled. Replacing or losing the key makes saved profiles unreadable. Never give it to a test copy; `scripts/test-copy.sh` generates a separate key for each copy.

```sh
openssl rand -hex 32 | npx wrangler secret put PROFILE_KEY --name cloud-agents
```

To get an email when an agent runs out of memory, or when the Worker itself answers with an error or crashes, run `scripts/alerts.sh <email>...` once. It creates or updates two Cloudflare monitors on the Worker's logs, using `cf`'s sign-in. They repeat hourly while the trouble lasts, and need neither the Worker nor an agent to be working.

Configuration is `cloudflare.config.ts`, built via `@cloudflare/vite-plugin` and deployed with the Cloudflare CLI (`cf`). Set `CLOUD_AGENTS_WORKER` to deploy an isolated test copy without touching production. From a checkout, a production deploy refuses to run if commits from `origin/main` are missing; set `ALLOW_OUTDATED_DEPLOY=1` to roll back on purpose. Workers Builds releases only commits that are on `main`. `cf` keeps its own sign-in; `scripts/deploy.sh` passes it Wrangler's sign-in instead, so both tools use the same account. The config pins the account ID, so a deploy elsewhere fails. Durable Objects are reached through typed `exports` from `cloudflare:workers`, not bindings.

The live Worker's `placement` in `cloudflare.config.ts` runs its API near London, where `Control` is, wherever a request comes from. From far away a request then crosses the world once rather than once per Durable Object it asks, and new agents are created near London too. The `cf-placement` header of an answer says where it ran.

### Test copies

Run `scripts/test-copy.sh <name>` to deploy `cloud-agents-test-<name>` and `scripts/test-copy.sh <name> --delete` to remove it and its containers. A copy's sandboxes are `basic` instances (¼ vCPU, 1 GiB), a sixth of the live Worker's `standard-2` in memory, which is most of what a sandbox costs; the end-to-end tests pass on them (`SANDBOX_INSTANCE` in `cloudflare.config.ts`). Only `cloud-agents` binds the live buckets and site visits database. Every other deployment (including `npm run test:e2e`) shares two **test-only** buckets. Copies can read and change each other's data. Don't put private data there. The test knowledge base starts empty and `site_visits` is unavailable.

In a cloud agent, `Egress` only replaces `Bearer set-by-cloud-agents` on non-browser HTTPS requests to the Cloudflare API. It permits reads within the `cloudflare-deploy` token's scope, including reads of production Worker settings and logs. It checks uploads and settings before attaching the token. Copies can use text, JSON, secrets, static assets, their own Durable Objects and containers, and the test buckets. Use the regular script deploy, not rollback to an old version. Delete pre-isolation copies before switching over: changing the deploy policy does not revoke bindings on versions already deployed.

The login is shared, not per agent: a sandbox can change or delete **any** test copy and run code in it. The registry login is pull-only for the whole account. Copies reuse digest-pinned sandbox and jobs images; if a new image is needed, build it from a trusted checkout. The sandbox can't push, delete images, edit existing container applications, or set up custom domains, routes, schedules or tail consumers.

The buckets are already provisioned. For a new account, run once from a signed-in checkout with the account ID from `.env`; the sandbox deploy token does not need bucket administration. Objects expire after one day (agent default, not requested).

```sh
set -a; . ./.env; set +a
for bucket in cloud-agents-test-files cloud-agents-test-kb; do
  npx wrangler r2 bucket create "$bucket"
  # agent-default (not a user rule): 2026-12-26
  npx wrangler r2 bucket lifecycle add "$bucket" expire-test-data '' --expire-days 1 --force
done
```

### Releasing while agents work

There is no need to wait until agents are idle. Cloudflare lets a busy Durable Object run its old code for up to 5 minutes, then restarts it on the new code, where the agent goes on:

- A `bash` command runs apart from the agent (`src/lasting-commands.ts`), which follows it again from its first output after the restart. Scheduled scripts and jobs go on too.
- An answer the model was writing is asked for again, so its tokens are paid for twice.
- `write`, `edit` and other tools that change something are not repeated. The agent is told the call was interrupted and may have partially run.
- A sandbox keeps its image until it next starts, so new code must work with the previous image.

New code must read what the previous release stored: don't rename or remove a stored field, a task or a signal while an agent may still have one. Release an upgrade of `@earendil-works/pi-durable` by itself, as an older version cannot open what a newer one wrote, so it cannot be rolled back.

### Local development

`npm run dev:offline` runs the Worker and its page at `http://localhost:8788` without Docker, a sign-in or a network connection. It leaves the containers out and answers for the rest itself (`offline/`):

- **The model** repeats your message. Lines such as `/schedule {"action":"list"}` in it are the tools it calls, one after the other.
- **Superhuman** has two tools: `/superhuman__list_threads {}` runs at once and `/superhuman__send_email {"to":"a@example.com","body":"Hello"}` waits for your approval. First load them with `/tool_search {"query":"superhuman send email"}`.
- **Any other host** is refused.

Its data is in `.cloudflare/offline`. Agents have no sandbox there and are told so; an agent on a runner works on your machine. Only the development server has this mode: a build refuses it.

`npm run dev:pi` also starts a Pi with the plugin in `clients/pi-roam`, signed in to that Worker, to try the plugin without your own Pi or the real agents. A cloud agent can run it in its sandbox and look at the page in its Chrome. It prints the address to open and two things to press the first time: the connection's **Use the cloud-agents CLI's sign-in**, and an Anthropic model provider with any text as its key, since Pi lists the models while the Worker's stand-in answers. Then sessions started on **Cloud** run in the Worker here, with their chat, approvals, watches and schedules; Files, Changes, Terminals and Desktop need a sandbox, which this Worker has none of. Run it again to load a change to the plugin. The Pi's files are in the system's temporary folder (`PI_DIR` names another), outside the repository: Pi Roam refuses a plugin whose folder holds Pi Roam's own plugins, as the plugin's `node_modules` do, so the script runs a copy of them.

For local containers, put `API_TOKEN=...` in `.dev.vars` and run `npx cf dev` with Docker running.

## Defaults the user did not set

These are marked `agent-default` in the code and are free to change: 30-minute sandbox idle timeout, a workspace backup every 10 minutes of work, 3 tries at restoring one, `standard-2` sandboxes (1 vCPU, 6 GiB), a one-day approval wait, the Superhuman free and blocked tool lists, 2-minute daemon connection idle, 5 model retries, 25-second longest wait per request, 16 MB of images per request to providers other than Anthropic, 20 minutes for a sign-in on the page and 20 seconds for each of its steps, memory alert checks every 5 minutes, medium thinking, 15 seconds before a question goes to Slack, 6,000 characters of each text for judging a run, `release` as the name of the branch a repository releases from, 30 branches followed per agent, two minutes to an hour between two looks at a branch, and 2 minutes for the watchdog's model to answer.

For the workspace: new agents are private until an admin chooses otherwise, sharing has no time limit, a disabled member's shared agents are shown to nobody, and Share is not offered while you are the only member.

For portals and fast starts: a 24-hour portal session and a one-minute ticket for it, 2 minutes for a portal's server to start and 5 seconds to end by itself, saving files 90 seconds after a portal was last used, repository setups reused for 72 hours, and an agent waiting up to 2 minutes while its setup is kept.

## Interactive architecture & statechart

Open [docs/architecture.html](docs/architecture.html) in a browser to explore the interactive boxes-and-lines system map and linked statechart across all Durable Objects, stateless `Egress`, sandboxes, outbound Mac/Rex runners, and TLA+ specs.

- Sign-in and per-user credentials for a team version.

## License

MIT. See [LICENSE](LICENSE).
