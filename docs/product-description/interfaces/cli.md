# The command line (`cloud-agents`)

## Summary

One command starts a turn; another can wait for it, inspect an agent or stop it. The agent lives on the Worker. Closing the terminal does not cancel the turn. See [agent states](../foundations/agent-states.md) and the [turn model](../foundations/turn-model.md).

## The simple case

```text
$ cloud-agents start --wait please explain --name of --queue
25efca4c-13eb-4dc9-b9ad-6f264e397b7c    please explain --name of --queue    anthropic/claude-opus-5-5

You said: please explain --name of --queue
```

Seen offline with the stand-in model. The first column is the **agent** id. `send` prints a different id: the **operation** that `wait` follows.

## Every command

The synopsis below groups related flags. `cloud-agents help` gives the full spelling. The command cases in `cli/cloud-agents.ts` are the source. “Seen” includes the original offline walkthrough; the verification section records the latest checks.

### Agents: the turn

| Usage line | Help text | What it prints |
| --- | --- | --- |
| `start [options] [--wait] <task...>` | Start in a project or repository, a sandbox or a runner; choose a model, speed, thinking, profile, network and allowed domains. | Agent id, name and model separated by tabs; with `--wait`, then the answer. |
| `send [--queue] [--wait] [--request-id ID] <id> <text...>` | Steer by default. `-` reads stdin. | Operation id, then the answer if waiting. |
| `wait <id> <operationId>` | Wait for one operation. | Answer on stdout (0), or “unanswered: …” on stderr (1). |
| `abort <id>` | "Interrupt this run; keep schedules, watches and sandbox" | `{"aborted":true}` always, also when nothing was running (seen at rest: read from the route, which does not check). |
| `stop [--tree] <id>` | "Abort, end schedules and watches, close portals and stop the sandbox (--tree includes children)" | `{"stopped":["<id>", …]}`, with `"warnings":["<id>: <text>"]` when saving a sandbox failed (seen without warnings; with `--tree` the child was listed before the parent). |
| `archive <id>` | "Hide an agent and its children; a new message brings one back" | `{"archived":["<id>", …]}` (seen). Refused while busy: `POST /agents/<id>/archive: 409 still running: <names>` on stderr, exit 1 (seen for `running` and for `waiting_approval`). |
| `restore <id>` | "Bring an archived agent and its children back" | `{"restored":["<id>", …]}` (seen). |

### Agents: looking

| Usage line | Help text | What it prints |
| --- | --- | --- |
| `ls [--all] [--shared]` | Fleet tree. | Id, bracketed run state and facts, UTC creation time, model and name. An indented second line says whose move it is (“Needs you”, “Working”, “Failed”, “Stopped”, “Done”) and any detail available. `--all` includes archived agents; `--shared` includes other members’ agents. |
| `status <id>` | State, sandbox, failures and spend. | Pretty JSON. `status`, `pendingApprovals`, optional `needsYou` and `archivedAt` come from the fleet record; `busy`, `pending`, `sandbox`, `usage` and optional `runFailure` are read from the agent. These reads can briefly disagree. |
| `log <id>` | "The transcript" | For each line: an empty line, `[<role> <ISO time>]`, the text. Roles: `user`, `message (<source>:<author>)` for anything not written by a person, `assistant`, `tool call` (name and JSON arguments), `tool result`, `tool error` (seen). Whole conversation every time; no paging, no follow, no "since". |
| `diff <id>` | "What the agent changed in its workspace; never wakes its sandbox" | Per file: empty line, `<status> <path>  +<n> -<n>`, then the patch or "(binary)", "(too long to show)", "(no text changes)"; "\n*N* more changed files are not listed."; or "Nothing recorded yet." (seen) / "This agent works on a runner; look at its files there." |
| `sql "<query>"` | "Query every transcript of your agents with SQLite SQL; without a query, the tables" | A tab-separated table with a header row (seen); without a query the schema text (seen). "Could not copy the newest entries of: …" on stderr when some agents could not be read. |
| `watches <id> [--stop <url>]` | "What wakes the agent on GitHub, or end one of these" | One URL per line; nothing when none (seen). `--stop`: `{"stopped":<n>}` (seen `{"stopped":0}` for a URL that was not watched, exit 0). |
| `schedules <id> [--stop/--run/--pause/--resume <schedule>]` | List, end, run now, pause or resume one. | JSON from the Worker. |
| `files` | "List files stored in R2" | `<id>⇥<created>⇥<size>B⇥<name>⇥from <agentId>` or "No files." (seen). |
| `download <fileId> [outPath]` | "Download a file from R2 (prints to stdout if outPath omitted)" | The bytes, or "Saved *n* bytes to *path*". |
| `egress [agentId] [--limit N]` | "Show sandbox HTTP/HTTPS and CONNECT egress log, without package downloads that went through (npm, pip and similar registries)" | `<HH:MM:SS>⇥ALLOW\|BLOCK⇥<status>⇥<method>⇥<url>[ [auth:<name>]][ <n> bytes]⇥(<ms>ms)⇥agent:<first 8 of id>` or "No egress events logged." (seen). Default limit 100. |

### Approvals

| Usage line | Help text | What it prints |
| --- | --- | --- |
| `approvals [--all]` | Pending calls; `--all` includes recent history. | “Nothing waiting.” or the first eight key characters, agent and task joined by slashes, title, state and arguments. States include “waiting until …”, “approved”, “refused”, “expired” and “withdrawn”; a decision without delivery says “not yet delivered”. |
| `approve <key>` | Copy `key/agent/task` to name one call, even when two agents ask for the same thing. A unique prefix also works. | Tool, “approved” and delivery result. |
| `refuse <key> [reason...]` | The agent gets the reason. | Tool, “refused” and delivery result. |

### The sandbox and the machine

| Usage line | Help text | What it prints |
| --- | --- | --- |
| `shell <id>` | "Open a terminal in the agent's sandbox, waking it" | "Starting the sandbox…" on stderr, then the remote shell in raw mode. Ends with the remote shell's exit code. "Opened elsewhere." when another viewer takes it; the server's reason or "The connection was lost." otherwise. Without a terminal on both stdin and stdout: "shell needs a terminal", exit 1 (seen). |
| `checkpoint-sandbox <id>` | "Save the agent's /workspace to R2 and container snapshot now" | Pretty JSON (seen `{"workspace": null}` on an agent with no sandbox). |
| `use-previous-backup <id>` | "Start the agent's next container from the backup before the latest (again: undo)" | Pretty JSON `{"workspace": …}`; seen refused: `… 409 There is no earlier backup`. |
| `stop-sandbox <id>` | "Save and stop the agent's container now" | `{"ok":true}` with `"warning"` if saving failed (seen without). |
| `network <agent> [on\|off\|runner-id]` | "Show or change web routing for a sandbox" | Raw JSON `{"route":"off","runners":[]}` (seen). A bad route: `… 400 expected on, off or a runner id` (seen). |
| `profiles [create\|delete <name>]` | "List, create or delete saved Chrome profiles" | Names, one per line; nothing when none (seen). |
| `profile <agent> [name\|--none]` | "Show or choose a profile while the sandbox is stopped" | The name or "No profile" (seen). While the sandbox runs: "Stop the sandbox before switching: cloud-agents stop-sandbox *id*". |
| `runners` | "List your paired outbound runners (online/offline)" | `<id>⇥[online\|offline\|revoked]⇥<hostname>⇥<platform>[⇥(<capabilities>)]⇥<name>` or "No runners paired." (seen `mac⇥[offline]⇥-⇥-⇥My Mac`, and after revoking `[revoked]`: a revoked runner stays listed). |
| `runners add <id> [--name N] [--cwd dir] [--save]` | "Register a paired runner and print its one-time token" | `id=<id>⇥name=<name>`, `token=rnr_…`, "(save this token now; pass --save to store in ~/.config/cloud-agents/runners/)" (seen); with `--save`: "Registered runner *id* and saved credentials to *file*". |
| `runners revoke <id>` | "Revoke a runner and sever its connection" | "Revoked runner *id*" (seen). |
| `runner start <id> [--token rnr_...] [--cwd dir] [--share-network]` | "Run the outbound Mac/Rex runner daemon on this machine" | A long-lived process: `[runner:<id>] starting (cwd=…, capabilities=…)`, `connected to <ws url>`, `disconnected (<code>: <reason>)`, `reconnecting in <ms>ms...` (1 s doubling to 30 s). Ctrl+C closes the link and exits. Without a token: "No runner token found for "mac". Pass --token or run \`cloud-agents runners add mac --save\`." (seen). |
| `setups`, `setups rm <owner/name>` | "Repositories whose setup is kept for new agents, and since when" / "Forget one…" | Pretty JSON (seen `[]`). |

### Projects, sharing, people

| Usage line | Help text | What it prints |
| --- | --- | --- |
| `projects` | "List your projects: named groups of agents, with or without a repository" | `<name>⇥<repo or ->⇥<sharing or "as the workspace">⇥<n> agents`; `1 agent` for one. This counts unarchived top-level agents. Nothing when none. |
| `projects add <name> [--repo owner/name] [--sharing private\|view\|prompt]` | "Make a project. Agents started in it start in its repository" | The same line without the count (seen). A duplicate: `… 400 There is a project Alpha already.` (seen). |
| `projects set <name> [--name N] [--repo owner/name\|none] [--sharing private\|view\|prompt\|default]` | "Change one. A sharing also shares the agents in it now; default lets new ones follow the workspace again" | The line, plus `⇥2 agents shared so now` when agents changed (seen). |
| `projects rm <name>` | "Remove one. Its agents stay as they are, in no project" | "removed *name*" (seen). |
| `mv <agent> <project\|none>` | Move this agent and descendants. | Number moved, saved project name and sharing. Project listings and family moves count different sets. |
| `share <id> private\|view\|prompt` | "Share an agent and those it started with the workspace: to read it, or to send it messages too, which it then works on as you and at your cost" | "view: 1 agent" (seen). Missing or wrong word: "Say how to share: private, view or prompt" (seen). |
| `workspace`, `workspace sharing private\|view\|prompt` | "Show the members and how new agents are shared" / "Choose how new agents are shared (admin only)" | "New agents: private", then active names. Admins see `<owner>⇥[active\|disabled <role>]⇥<name>⇥email=<…>` instead. |
| `whoami` | "Show the authenticated owner, role, email and linked Slack ID" | `owner⇥role=admin⇥name=owner⇥email=-⇥slack=-` (seen). |
| `users`, `users add <owner> [--name N] [--email E\|""] [--slack U...\|""] [--admin]`, `users disable <owner>` | "List users (admin only)" … | `<owner>⇥[active admin]⇥<name>⇥email=…⇥slack=…`; add prints `<owner>⇥<role>⇥<name>⇥…`; "Disabled bob" (seen). |
| `tokens [--owner O]`, `tokens create [--owner O] [--label L]`, `tokens revoke <id>` | "List API tokens (hashes only, never raw secrets)" … | `<id>⇥[active\|revoked]⇥owner=…⇥label=…⇥lastUsed=<time\|never>`; create prints `id=…`, `token=…`, "(save this token now; it will not be shown again)" (seen). |

### Sign-ins, secrets, connectors, the rest

| Usage line | What it prints |
| --- | --- |
| `config <url> <token>` — "Save the Worker URL and API token" | "Saved /home/…/.config/cloud-agents/config.json" (seen). |
| `login <provider> [--link]` | Opens a provider flow by printing a URL or code. A step needing a typed answer requires a terminal; a pipe gets an error. |
| `creds`, `creds push <provider> [--from <auth.json>]`, `creds key <provider> [--value-cmd "<command>"]`, `creds github`, `creds rm <provider>` | `<provider>⇥<type>[, expires <ISO>]` (seen `anthropic⇥api_key`); "Uploaded *provider* (*type*)"; "Deleted *provider*". |
| `secrets`, `secrets set`, `secrets rm`, `details` | Lists uses, not secret values. A host receives a header, an environment secret goes into a sandbox, a typed secret or card goes into a form. `--approve` asks before typing; `--no-approve` turns it off. `details` manages addresses, phone and email. |
| `instructions`, `instructions push <file>` | "--- shared", text or "(none)", "--- personal", … (seen); "*ISO time* Stored *file*". |
| `connectors`, `connectors directory`, `connectors add`, `connect`, `accounts`, `disconnect`, `connector-tools` | Lists services, connection state, available accounts and tools. A connection needing sign-in prints a link. |
| `jobs` and its nine sub-commands | `<name>⇥running\|on\|off⇥never ran \| last <outcome> <time> in <n>m⇥next <time>⇥<h>/<max>h this month`; others raw JSON. Jobs are scheduled containers, not agents; out of this description's scope. |
| `slack-config --bot-token <xoxb-...> --signing-secret <hex>` | "Uploaded slack-bot token" / "Uploaded slack-signing-secret". |
| `test-copy-login <worker>` | Raw JSON. A developer's command listed among the owner's. |

Source: `cli/cloud-agents.ts` (`USAGE`, `main`, `secretsCommand`, `jobsCommand`), `cli/login.ts`, `cli/secrets.ts`, `cli/shell.ts`, `cli/runner.ts`.

## The interaction, event by event

### Starting

`CLOUD_AGENTS_URL` and `CLOUD_AGENTS_TOKEN` together take precedence over the saved sign-in. Setting just one is an error. With neither set the CLI uses `~/.config/cloud-agents/config.json`. `config` writes it; `whoami` checks whose token it is.

For `start`, put options before the task. For `send`, put them before the agent id. The first positional word ends option parsing. A bare `--` ends options earlier: `start -- --wait` sends the literal task “--wait”. Words after the agent id are message text, even `--queue`. The shell still decides quotes and whitespace. `send <id> -` takes the whole standard input.

### Ending at once

An empty task or message, conflicting `--steer` and `--queue`, unknown or repeated single-use options, a missing project or an explicit model absent from `/models` fail before work starts. A non-JSON response names the request and HTTP status and points to the URL and sign-in. A refusal exits 1.

### Becoming a run

At rest a message starts a run. During work it steers unless `--queue` was supplied. `send` prints the operation id without distinguishing those cases. On an uncertain delivery, repeat **the same message** with `--request-id` and the id in the error; the Worker recognises the same operation. Reusing that id for different text is not an edit. A new invocation otherwise gets a fresh id. `start` does not have that retry option.

### While the agent works

`--wait` and `wait` ask for the result in 25-second long polls. After a running response, a status change goes to stderr, not the answer stream. “Waiting for approval. See cloud-agents approvals.” means a call needs attention. No partial answer streams here. A `status` snapshot shows pending operations, not whether each queued message is a steer or a follow-up. `ls` adds a plain-language line to the raw run state. It reads the needs-you flag and pending count, not the full list of questions, retries or schedules.

### When it ends

An answer follows a blank line on stdout. No answer, including an unknown operation, gives “unanswered: *reason* (see `cloud-agents status <id>`)” on stderr and exits 1. A later `wait` can repeat an answer. Neither waiting nor printing a transcript marks the agent seen. The shell status of a non-waiting `send` or `start` says only whether the request succeeded.

Source: `cli/cloud-agents.ts` (`main`, `messageArgs`, `loadConfig`, `api`, `waitFor`, `toCliAgentRecord`), `src/index.ts` (`answerApi`), `src/agent.ts` (`deliver`, `status`), `clients/pi-roam/whose-move.ts`.

## Variants

| Variant | Set before | Changed during |
| --- | --- | --- |
| Device | No effect: there is no narrow or wide. Output is not wrapped or coloured and does not look at the terminal's width. `shell` alone needs a real terminal and sends its size (`cols`, `rows`). | `shell` follows a resize. Otherwise no effect. |
| The agent’s state | At rest a message starts work. While busy the default is to steer. A pending call can hold up the message. | The long poll follows the operation through those changes. A message to an archived agent brings that agent back. |
| Whose agent | Own: everything. Shared to read: `status`, `log`, `diff`, `wait`, and `ls --shared` to find it (not `schedules`, `watches`, `egress`); others answer "403 its owner shared this agent to read only" or "403 only its owner can do this". Shared to prompt: also `send` and `abort`, not `stop`, `archive`, `share`, `shell`. Read from `src/sharing.ts`; not run with a second member. | The owner changing sharing mid-wait makes the next 25-second request fail with 404 or 403; the wait exits 1. Read only. |
| Kind of agent | `ls` indents children; `--tree` on `stop` includes them; `archive` and `restore` always include them; `mv` and `share` always include them. A runner agent (`--target runner:<id>`): no `--repo`, `--network`, `--profile`; `diff` says "This agent works on a runner; look at its files there."; `network` and `profile` answer "409 not a sandbox". In a project: `start --project` starts in its repository. | No effect. |
| Keys held | Not applicable: the terminal's own keys only. Enter runs the command. Ctrl+C ends the invocation (see below). In `shell` every key, Ctrl+C included, goes to the remote shell. | Ctrl+C during `--wait`: exit 130, the agent goes on. |

## Cancel and interrupt

The CLI has no "before it becomes a run" that lasts: the request is sent as soon as Enter is pressed. The left column is the moment between Enter and the printed id (at most 60 s); the right column is a `--wait` or `wait` in progress.

| Event | Before it becomes a run (the request is in flight) | While the agent works (`--wait` holds the terminal) |
| --- | --- | --- |
| Stop | Ctrl+C: exit 130; the message may or may not have arrived and nothing says which. | Ctrl+C ends the wait only (seen: exit 130, `ls` still `[running]`, `status` still shows the operation `running`; `wait <id> <op>` later picked it up and printed the answer). To stop the agent: `abort <id>` or `stop <id>` from another terminal; the wait then prints "unanswered: aborted" and exits 1. |
| Sending another message meanwhile | Use another terminal. | `send` steers; `send --queue` waits behind the run. Both may appear as “queued” in `status`. |
| Going elsewhere | No page to leave. | From another terminal use `wait` with a known operation id. `start` prints the agent id, not the operation id. |
| The agent finishes, asks or fails meanwhile | The agent may settle before the response arrives. | Answer: exit 0. Unanswered: exit 1. An answer can itself ask a question. |
| An approval or another question arrives | No separate prompt. | At a poll boundary a pending approval points to `cloud-agents approvals`. Decide in another terminal or interface. |
| Another wake | It may make the agent busy. | Wait follows this operation, not every subsequent wake. |
| Reload | Repeating a start can create another agent. | Repeat `wait` safely, or reuse the same `send --request-id` for the same message. |
| Hidden or closed | The shell owns this. | Closing a terminal can kill the wait, not the Worker’s run. |
| Network lost | A failed `send` prints a request id to reuse. | One retry for a connection error or timeout polling; a second can end the wait. |
| The sign-in runs out | "GET /agents: 401 unauthorised", exit 1 (seen with a wrong token). Tokens do not expire by themselves; one ends when revoked or its user is disabled. Nothing suggests `config`. | The next 25-second request answers 401; the wait exits 1. |
| Second device or member | The same conversation. | Stop elsewhere can end the wait unanswered. |
| Target changes | The id survives renaming and moving. | A stop can interrupt work. The current operation remains addressable. |
| The window changes | No effect. | No effect (`shell`: the remote size follows). |

## Interactions with other systems

**Access and sharing.** The token is a person: every command acts as that member. `share`, `projects set --sharing` and `workspace sharing` are the three levels the page has. `ls --shared` adds other members' shared agents, marked "*owner*'s, to view"; without it they are absent, and there is no way to list only them.

**What is kept, and where.** On the owner's machine: `~/.config/cloud-agents/config.json` (`{"url", "token"}`, file mode 0600, directory 0700; seen), and after `runners add --save` one file per runner under `~/.config/cloud-agents/runners/<id>.json` with the address, id, runner token and working directory, same modes. The token is stored in clear text. `CLOUD_AGENTS_URL` and `CLOUD_AGENTS_TOKEN` override the file when both are set. Nothing else: no history, no last agent, no drafts, no operation ids. On the Worker: everything else.

**Parents and children.** `ls` is the only tree; it indents by generation and shows a child whose parent is not in the listing as a root. `archive`, `restore`, `mv`, `share` take the family; `stop` takes it only with `--tree`; `abort`, `send` take one agent. A person's `send` to a child makes that child's run *owed*.

**Archived agents.** Hidden from `ls` unless `--all`, where they carry the word `archived` after the run state. Seen: archiving a child alone leaves it indented under its listed parent in `ls --all`; a `send` to an archived child of an archived parent restores the child only, and `ls --all` then shows a listed child under an archived parent, while plain `ls` shows that child as a root.

**Offline and reconnection.** No outbox. Only the wait poll retries a dropped request; the runner daemon has its own reconnect loop.

**Other devices and members.** No command watches. A change made elsewhere is seen at the next `ls`.

**Notifications and unread.** The CLI neither reads nor writes *seen*. Nothing read here clears *unread* or holds back the Slack or push alert. The CLI has no bell and prints nothing by itself.

**Slack, the command line and Pi.** Slack and the CLI both use “Needs you” and steer by default. A decision in the CLI also retires the buttons on tracked Slack cards for that call. Pi can import the saved CLI sign-in, not the shell’s environment override.

**Phone and desktop.** This is a terminal, not the page. It has no phone layout or desktop pane.

**Keyboard and assistive technology.** Plain text, no colour, no cursor movement, no spinner: a screen reader reads it as written. `ls` lines are long (a 36-character id first), so the state word is heard after the id.

## Edge cases

- A command that waits may already have printed an id when it exits 1. The answer is not the whole of stdout.
- `stop` also ends future work at rest. `abort` interrupts a run. `stop-sandbox` is a separate request to save and shut down the container.
- Use the full agent id. The eight characters in a Slack list are not a CLI agent selector. Approval key prefixes are a different thing.
- `shell` takes over the terminal; `runner start` stays alive. The rest of the output mixes tables, text and JSON. There is no general JSON switch.

## Open questions and verification

Seen with `npm run dev:pi`’s local Worker: literal flags through `start` and `send`, the answer, `ls`, an unknown operation and an unavailable model (both exit 1). `test/cli.test.ts` also drives the program with mocked replies for stdin, refusal handles and decision history. Real provider sign-in, a paired runner, a connection dropping mid-poll and delivery of external actions were not exercised. [Verdicts](../verdicts/cli.md).

Verified against tmustier/cloud-agents commit `d0454d4`.
