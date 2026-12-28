# The command line (`cloud-agents`)

How the same objects and events appear in the command line. States are in [agent-states](../foundations/agent-states.md); how a message becomes work is in [turn-model](../foundations/turn-model.md). Words in *italics* are in the [glossary](../glossary.md) or in [raw/cli-glossary.md](../raw/cli-glossary.md).

Everything quoted under "seen" was run on the offline Worker (`npm run dev:offline`, `CLOUD_AGENTS_URL=http://localhost:8788 CLOUD_AGENTS_TOKEN=offline node cli/cloud-agents.ts …`) on 2026-12-26. Tabs in output are written here as `⇥`.

## Summary

`cloud-agents` is one program with 77 usage lines and no interactive mode. Each invocation makes one or a few HTTP requests to the Worker with a bearer token, prints, and exits. It has no memory between invocations except one file with the address and token. It is the widest interface in the product by number of actions (it is the only place for runners, network routing, sandbox backups, tokens, users, jobs, SQL over transcripts, a terminal in the sandbox, stopping an agent at rest, aborting without stopping, and queueing behind a run) and the narrowest by what it shows of an agent's state: `ls` prints the *run state* word and nothing else that the page computes. It cannot show or change *unread*, *needs you*, the *status line*, *suggested replies*, *pinned*, *landings*, the name, or the model of an existing agent.

The unit is still a *turn*, taken one invocation at a time: `send` (or `start`) gives a message and prints an *operation id*; `--wait` or a later `wait` holds until that operation *settles* and prints the agent's last answer; everything in between is invisible unless the owner runs `ls`, `status` or `log` from another terminal.

Source: `cli/cloud-agents.ts` (all of it), `cli/login.ts`, `cli/secrets.ts`, `cli/shell.ts`, `cli/runner.ts`, `cli/network.ts`, `src/index.ts` (`answerApi`), `src/agent.ts` (`deliver`, `wait`, `abort`, `stop`, `status`, `transcript`), `src/protocol.ts` (`formatFleetTree`).

## The simple case

Seen:

```
$ cloud-agents start --wait say hello world
262f20db-4d08-4d94-98b2-ed6603dcddf5⇥say hello world⇥anthropic/claude-opus-5-5

You said: say hello world
$ echo $?
0
$ cloud-agents ls
262f20db-4d08-4d94-98b2-ed6603dcddf5⇥[idle $0.0002]⇥2026-12-26T20:39⇥anthropic/claude-opus-5-5⇥say hello world
$ cloud-agents send --wait 262f20db-4d08-4d94-98b2-ed6603dcddf5 hello
9840a18c-4f1a-426a-bd1b-69a50267cfb5

You said: hello
```

`start` prints one line at once: id, name, model, tab-separated. With `--wait` nothing more is printed while the agent works; when the run's first operation settles, an empty line and then the whole text of the agent's last answer. `send` prints the operation id alone on a line, and with `--wait` the same empty line and answer. Everything is on standard output; nothing goes to standard error on success.

## Every command

Usage lines are exactly as `cloud-agents` prints them (run with no command, `help` or `--help`: exit 0; with an unknown command: the same text, exit 1). There is no per-command help and no `--version`. Output formats are from the code and, where marked "seen", from the offline Worker.

### Agents: the turn

| Usage line | Help text | What it prints |
| --- | --- | --- |
| `start [--name N] [--model provider/model] [--project name] [--repo owner/name[@branch]] [--target sandbox\|runner:<id>] [--cwd dir] [--allow-domain host]... [--no-internet] [--network on\|off\|runner-id] [--profile name] [--wait] <task...>` | "Start an agent; prints its id. In a project it starts in the project's repository" | `<id>⇥<name>⇥<model>` (seen). With `--wait`, then as `wait`. No task: the usage line on stderr, exit 1 (seen; the error's usage says `[--model M]`, the help says `[--model provider/model]`). |
| `send [--steer] [--wait] <id> <text...>` | "Message an agent (steer joins the current run)" | The operation id (a UUID) alone (seen). With `--wait`, then as `wait`. |
| `wait <id> <operationId>` | "Wait for one operation to settle" | `\n<last answer text>` when it settled as done; `\nunanswered: <reason> (see \`cloud-agents status <id>\`)` otherwise. Exit 0 in both cases (seen). |
| `abort <id>` | "Stop the agent's current work" | `{"aborted":true}` always, also when nothing was running (seen at rest: read from the route, which does not check). |
| `stop [--tree] <id>` | "Abort an agent and stop its sandbox (--tree includes children)" | `{"stopped":["<id>", …]}`, with `"warnings":["<id>: <text>"]` when saving a sandbox failed (seen without warnings; with `--tree` the child was listed before the parent). |
| `archive <id>` | "Hide an agent and its children; a new message brings one back" | `{"archived":["<id>", …]}` (seen). Refused while busy: `POST /agents/<id>/archive: 409 still running: <names>` on stderr, exit 1 (seen for `running` and for `waiting_approval`). |
| `restore <id>` | "Bring an archived agent and its children back" | `{"restored":["<id>", …]}` (seen). |

### Agents: looking

| Usage line | Help text | What it prints |
| --- | --- | --- |
| `ls [--all] [--shared]` | "List agents as a fleet tree (--all includes archived ones, --shared those other members shared with the workspace)" | One line per agent: two spaces of indent per generation, then `<id>⇥[<status>[ archived][ sandbox][ $<cost to 4 places>][ <owner>'s, to <view\|prompt>][ shared to <view\|prompt>]]⇥<created, UTC to the minute>⇥<model>⇥<name>`. Roots newest-created first; children oldest first under their parent. Nothing at all when there are no agents (seen). |
| `status <id>` | "Busy state, sandbox, failures and spend" | The Worker's status object, pretty-printed JSON: `id`, `target`, `busy` (true/false), `sandbox` (true/false), `pending` (a list of `{operationId, status}` with status `running` or `queued`), `usage` (`input`, `output`, `cost`), `owner`, `requester`, `name`, and when they exist `cwd`, `workspaceSavedAt`, `parentId`, `allowedDomains`, `runFailure` (`reason`, `detail`) (seen). |
| `log <id>` | "The transcript" | For each line: an empty line, `[<role> <ISO time>]`, the text. Roles: `user`, `message (<source>:<author>)` for anything not written by a person, `assistant`, `tool call` (name and JSON arguments), `tool result`, `tool error` (seen). Whole conversation every time; no paging, no follow, no "since". |
| `diff <id>` | "What the agent changed in its workspace; never wakes its sandbox" | Per file: empty line, `<status> <path>  +<n> -<n>`, then the patch or "(binary)", "(too long to show)", "(no text changes)"; "\n*N* more changed files are not listed."; or "Nothing recorded yet." (seen) / "This agent works on a runner; look at its files there." |
| `sql "<query>"` | "Query every transcript of your agents with SQLite SQL; without a query, the tables" | A tab-separated table with a header row (seen); without a query the schema text (seen). "Could not copy the newest entries of: …" on stderr when some agents could not be read. |
| `watches <id> [--stop <url>]` | "What wakes the agent on GitHub, or end one of these" | One URL per line; nothing when none (seen). `--stop`: `{"stopped":<n>}` (seen `{"stopped":0}` for a URL that was not watched, exit 0). |
| `schedules <id> [--stop <schedule>]` | "What the agent does later or repeatedly, or end one of these" | Pretty-printed JSON list (`id`, `time`, `message`, `nextAt` in Unix ms) (seen), `[]` when none; `--stop`: `{"stopped": <n>}`. |
| `files` | "List files stored in R2" | `<id>⇥<created>⇥<size>B⇥<name>⇥from <agentId>` or "No files." (seen). |
| `download <fileId> [outPath]` | "Download a file from R2 (prints to stdout if outPath omitted)" | The bytes, or "Saved *n* bytes to *path*". |
| `egress [agentId] [--limit N]` | "Show sandbox HTTP/HTTPS and CONNECT egress log" | `<HH:MM:SS>⇥ALLOW\|BLOCK⇥<status>⇥<method>⇥<url>[ [auth:<name>]][ <n> bytes]⇥(<ms>ms)⇥agent:<first 8 of id>` or "No egress events logged." (seen). Default limit 100. |

### Approvals

| Usage line | Help text | What it prints |
| --- | --- | --- |
| `approvals [--all]` | "Tool calls waiting for your approval" | "Nothing waiting." or, per approval: `<first 8 of key>⇥<tool>⇥agent <agentId>⇥waiting until <ISO time>` (with `--all` also `approved` / `refused`), then the arguments as pretty JSON, then an empty line (seen). |
| `approve <key>` | "Let a waiting call run (key prefix is enough)" | `<tool>: approved (<delivered>)` |
| `refuse <key> [reason...]` | "Refuse it; the agent sees the reason" | `<tool>: refused (delivered)` (seen). The agent's conversation then holds "Tool call blocked: Your owner refused this, so it was not run. Their reason: not today thanks" (seen in `log`). |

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
| `projects` | "List your projects: named groups of agents, with or without a repository" | `<name>⇥<repo or ->⇥<sharing or "as the workspace">⇥<n> agents`; nothing when none (seen `Alpha⇥-⇥as the workspace⇥1 agents`). |
| `projects add <name> [--repo owner/name] [--sharing private\|view\|prompt]` | "Make a project. Agents started in it start in its repository" | The same line without the count (seen). A duplicate: `… 400 There is a project Alpha already.` (seen). |
| `projects set <name> [--name N] [--repo owner/name\|none] [--sharing private\|view\|prompt\|default]` | "Change one. A sharing also shares the agents in it now; default lets new ones follow the workspace again" | The line, plus `⇥2 agents shared so now` when agents changed (seen). |
| `projects rm <name>` | "Remove one. Its agents stay as they are, in no project" | "removed *name*" (seen). |
| `mv <agent> <project\|none>` | "Put an agent, with the agents it started, in a project. They are then shared as a new agent there would be" | "2 agents in alpha, private" (seen: the project's name as typed, not as stored). |
| `share <id> private\|view\|prompt` | "Share an agent and those it started with the workspace: to read it, or to send it messages too, which it then works on as you and at your cost" | "view: 1 agent" (seen). Missing or wrong word: "Say how to share: private, view or prompt" (seen). |
| `workspace`, `workspace sharing private\|view\|prompt` | "Show the members and how new agents are shared" / "Choose how new agents are shared (admin only)" | "New agents: private", then `<owner>⇥[active\|disabled <role>]⇥<name>⇥email=<…>` (seen). |
| `whoami` | "Show the authenticated owner, role, email and linked Slack ID" | `owner⇥role=admin⇥name=owner⇥email=-⇥slack=-` (seen). |
| `users`, `users add <owner> [--name N] [--email E\|""] [--slack U...\|""] [--admin]`, `users disable <owner>` | "List users (admin only)" … | `<owner>⇥[active admin]⇥<name>⇥email=…⇥slack=…`; add prints `<owner>⇥<role>⇥<name>⇥…`; "Disabled bob" (seen). |
| `tokens [--owner O]`, `tokens create [--owner O] [--label L]`, `tokens revoke <id>` | "List API tokens (hashes only, never raw secrets)" … | `<id>⇥[active\|revoked]⇥owner=…⇥label=…⇥lastUsed=<time\|never>`; create prints `id=…`, `token=…`, "(save this token now; it will not be shown again)" (seen). |

### Sign-ins, secrets, connectors, the rest

| Usage line | What it prints |
| --- | --- |
| `config <url> <token>` — "Save the Worker URL and API token" | "Saved /home/…/.config/cloud-agents/config.json" (seen). |
| `login <provider> [--link]` — "Sign in to a subscription: anthropic (Claude) or openai-codex (ChatGPT)…" | "Open *url*", or "Open *url* and type the code *code*"; a question on stderr ("Paste the code Anthropic shows after you sign in:" seen); asks the Worker every 2 s; "Signed in to *provider*". "bogus has no sign-in" for an unknown provider (seen). |
| `creds`, `creds push <provider> [--from <auth.json>]`, `creds key <provider> [--value-cmd "<command>"]`, `creds github`, `creds rm <provider>` | `<provider>⇥<type>[, expires <ISO>]` (seen `anthropic⇥api_key`); "Uploaded *provider* (*type*)"; "Deleted *provider*". |
| `secrets [--repo owner/name]`, `secrets set <NAME> … --host … \| --env`, `secrets rm <NAME>` | `<name>⇥<repo or "every agent">⇥<how>⇥<updated>` or "No secrets."; "Saved⇥…"; "Deleted *name*" (seen). The value is never an argument: a hidden prompt on a terminal ("Value of *NAME* (not shown; leave empty to keep the one it has): "), standard input when piped (seen), or `--value-cmd`. |
| `instructions`, `instructions push <file>` | "--- shared", text or "(none)", "--- personal", … (seen); "*ISO time* Stored *file*". |
| `connectors`, `connectors add …`, `connect <id> [--key-cmd …]`, `disconnect <id>`, `connector-tools` | `<id>⇥<state>⇥<offered>/<tools> tools offered, <n> need approval[⇥sign in: <url>]` (seen `superhuman⇥ready⇥2/2 tools offered, 1 need approval`); "*id*: *state*" and "Sign in: *url*"; "*id*: removed" / "was not connected". |
| `jobs` and its nine sub-commands | `<name>⇥running\|on\|off⇥never ran \| last <outcome> <time> in <n>m⇥next <time>⇥<h>/<max>h this month`; others raw JSON. Jobs are scheduled containers, not agents; out of this description's scope. |
| `slack-config --bot-token <xoxb-...> --signing-secret <hex>` | "Uploaded slack-bot token" / "Uploaded slack-signing-secret". |
| `test-copy-login <worker>` | Raw JSON. A developer's command listed among the owner's. |

Source: `cli/cloud-agents.ts` (`USAGE`, `main`, `secretsCommand`, `jobsCommand`), `cli/login.ts`, `cli/secrets.ts`, `cli/shell.ts`, `cli/runner.ts`.

## The interaction, event by event

```mermaid
stateDiagram-v2
    [*] --> parsing : cloud-agents send|start …
    parsing --> exit_1 : missing argument / usage / not configured (nothing sent)
    parsing --> requesting : one POST, 60 s limit
    requesting --> exit_1 : 4xx, 5xx, "fetch failed", timeout (the message may or may not have arrived)
    requesting --> printed_id : the Worker accepted; the id is printed
    printed_id --> exit_0 : without --wait
    printed_id --> waiting : with --wait (or a later `wait`)
    waiting --> waiting : every 25 s the Worker answers "running" and the CLI asks again, silently
    waiting --> exit_0 : settled done (answer printed) or unanswered (reason printed)
    waiting --> exit_130 : Ctrl+C (the agent goes on)
    waiting --> exit_1 : a request fails (the agent goes on)
```

### Starting

The owner types a command. Two things are decided on the owner's machine before anything is sent:

- **Where and as whom.** If both `CLOUD_AGENTS_URL` and `CLOUD_AGENTS_TOKEN` are set, they are used; otherwise `~/.config/cloud-agents/config.json` is; otherwise "Not configured: run \`cloud-agents config <url> <token>\`" (seen). Setting only one of the two variables is ignored without a word.
- **What the words mean.** Arguments are split by a home-made parser: a named option takes the next word; a flag is removed wherever it stands; then **every remaining word that starts with `--` is dropped**. The rest, joined by single spaces, is the task or the text.

For `start`, a `--project` name is first looked up with a second request (case-insensitive, or by id): "You have no project Nope. See them with: cloud-agents projects" (seen).

### Ending at once

Nothing is sent when: the command is unknown (usage, exit 1); an id is missing ("missing argument", seen for `send`, `abort`, `stop --tree`, `wait <id>`, `approve`); an option has no value ("--name needs a value", seen); `start` has no task (usage line); the configuration is missing.

Refused by the Worker with nothing changed (stderr, exit 1): `404 no such agent` (also for another member's unshared agent, a name instead of an id, or the first 8 characters of an id: seen `status 262f20db` → "GET /agents/262f20db: 404 no such agent"); `403 its owner shared this agent to read only`; `403 only its owner can do this`; `401 unauthorised` (seen with a wrong token); `404 no active runner mac` (seen); `400 no such project`, `400 Choose an existing profile for a sandbox`, `400 network must be on, off or a runner id for a sandbox`.

`send <id>` with no text is **not** refused: it sends an empty message, which is accepted and starts a run (seen; `log` shows a `[user …]` line with nothing under it and the agent answering).

### Becoming a run

The request is one `POST /agents` (start) or `POST /agents/<id>/messages` with `{text, steer}`. Once the Worker answers, the id is printed and the message cannot be taken back by this invocation. What the CLI then knows and does not say:

- The Worker's answer says whether the message was `accepted` (started a run) or not (joined a busy agent). The CLI prints only the operation id, so `send` to a working agent and to an agent at rest look the same (seen: both print one UUID).
- Without `--steer` the message *queues* behind the current run; with `--steer` it is read at the agent's next step. This is the reverse of the page, whose message box always steers.
- `send` carries no key of its own, so repeating the command after a failure sends the message twice if the first did arrive.
- A message to an archived agent restores that agent alone (seen: `ls` after `archive` then `send` shows it again).
- `start` names the agent with the first 60 characters of the task unless `--name` is given, and its first operation id is `task:<agent id>` (seen in `status`), which `start` does not print.

### While the agent works

`--wait` shows **nothing**: no dots, no step, no elapsed time, no partial answer (seen with a 12-second run: the terminal sat on the operation id). The CLI asks `GET /agents/<id>/wait/<op>?timeout=25000` again and again; the Worker holds each request up to 25 s and answers `202 {"status":"running"}`. There is no overall limit: a run parked on an approval is waited for up to the approval's 24 hours, with no hint that an approval is what it waits for (seen: `send --wait` to an agent in `waiting_approval` printed the id and hung; `status` showed the message as `queued` behind `task:… running`).

From another terminal, at the same time (all seen):

- `ls` shows `[running …]` (or `[waiting_approval …]`), with no step or *status line*, although the Worker sends it (`activity`) and the CLI parses it.
- `status` shows `"busy": true` and `pending` with one `running` operation and each later message as `queued`. A steered and a queued message both show as `queued`.
- `log` shows the conversation up to the last committed entry; queued and steered messages are not in it until taken.
- `archive` is refused: "409 still running: say hello world".
- `send` queues or steers; `abort` ends the run; `stop` ends the run and more.

### When it ends

`wait` (and `--wait`) prints an empty line and then:

| The operation settled as | Printed | Exit |
| --- | --- | --- |
| done | the last answer's text (may be empty: then only the empty line) | 0 |
| aborted (`abort`, `stop`, the page's Stop) | `unanswered: aborted (see \`cloud-agents status <id>\`)` (seen) | 0 |
| failed, e.g. an unknown model | `unanswered: no_model (see \`cloud-agents status <id>\`)` (seen; `status` then has `"runFailure": {"reason": "no_model", "detail": "Model bogus/model is not available"}`) | 0 |
| an operation id the agent does not know | `unanswered: not_found (see …)` (seen) | 0 |
| a queued message withdrawn by a stop | `unanswered: <reason>` (read from the code; the reason was not seen) | 0 |

Waiting again for an operation that already settled prints its answer again (seen), so `wait` is also "show me that answer once more".

The operation is one message's turn, not the *run*: if other messages are queued behind it, `wait` returns when this one's answer is written and the agent goes on working. Conversely the *judge* has not run yet when `wait` returns, and the CLI never shows its verdict.

After the end, `ls` shows `[idle …]`, `[failed]` or `[stopped …]`. Nothing in the CLI says whether the answer asked something, whether it is unread, or whether Slack was told. An answer read through `wait` or `log` does **not** count as *seen*: the page keeps showing the agent as unread (blue dot, bold) and the Slack/push alert for a question still goes out 15 s after judging (read from `attentionOf` and the `seen` route, which the CLI never calls; not checked on the page).

Source: `cli/cloud-agents.ts` (`waitFor`, `api`, `option`, `flag`, `positional`, `loadConfig`, cases `start`, `send`), `src/index.ts` (the `messages`, `wait`, `abort`, `stop`, `archive` routes), `src/agent.ts` (`deliver`, `wait`, `status`).

## What the CLI calls each state

`ls` prints fact 1 (the run state) and fact 2 (archived) of [agent-states](../foundations/agent-states.md), plus `sandbox`, cost and sharing. `status` prints none of the five words: it has `busy` and `runFailure` instead. Each row below was seen on the offline Worker unless marked.

| Situation ([agent-states](../foundations/agent-states.md#the-same-states-place-by-place)) | The page | `ls` | `status` | Anything else in the CLI |
| --- | --- | --- | --- | --- |
| Working | pulsing dot; the step as the line; "Working…" | `[running $0.0005]` | `"busy": true`; `pending: [{…, "status": "running"}]` | — (the step is not shown) |
| Waits for an approval | "?"; "Waits for your approval"; card | `[waiting_approval $0.0005]` | `"busy": true`; identical to working | `approvals` lists it with "waiting until *time*" |
| Asked a question (owed run) | "?"; "Asks whether…"; replies | `[idle …]` | `"busy": false` | — (read only: the offline stand-in has no judge to make this state) |
| Finished, not yet seen | blue dot; bold | `[idle …]` | `"busy": false` | — |
| Finished, seen | no mark | `[idle …]` | `"busy": false` | — |
| Finished, all branches landed | green tick; "PR 38 released" | `[idle …]` | `"busy": false` | — (no landings anywhere in the CLI; read only) |
| Finished, waiting on the world | eye or calendar sign | `[idle …]` | `"busy": false` | `schedules <id>`, `watches <id>`, one agent at a time |
| Failed (owed) | "!"; "Failed: *reason*" | `[failed]` | `"busy": false`; `"runFailure": {"reason": "no_model", "detail": "Model bogus/model is not available"}` | `wait` prints "unanswered: no_model" |
| Run stopped with Stop / `abort` | no mark, no line | `[idle …]` | `"busy": false`; `"runFailure": {"reason": "aborted"}` | `wait` prints "unanswered: aborted" |
| Agent stopped as a whole | no mark | `[stopped …]` | `"busy": false`; no word for stopped | — |
| Child asked something (not owed) | grey line at most | indented `[idle …]` under its parent | `"parentId"` | — |
| Quiet for 3 days | folded under "*n* quiet" | `[idle …]` | — | — (read only) |
| Archived | under "Archived" | not listed; with `--all`: `[idle archived …]`, `[stopped archived …]` | no word for archived | — |
| Never ran (opened empty) | no mark | `[idle]` (no cost) | — | read only; the CLI cannot make one |
| Shared by the owner | "Shared: workspace can read" | `[idle $0.0025 shared to view]` | — | — |
| Another member's, shared | "Shared with you" group | with `--shared`: `[idle bob's, to view]` (read only: one member offline) | — | — |
| Sandbox awake | not shown in the list | `[running sandbox $0.01]` (read only: no containers offline) | `"sandbox": true`, `workspaceSavedAt` | — |

Words that differ:

| Thing | Page | CLI |
| --- | --- | --- |
| At rest | nothing | `idle` |
| Working | "Working" | `running` (`ls`), `busy` (`status`), "still running" (archive refusal, also for an agent waiting for approval) |
| Stop the run | "Stop" | `abort`; its help says "Stop the agent's current work" |
| Stop the agent | "Stop it and its agents" | `stop --tree`; `stop` alone has no page equivalent |
| Refuse an approval | "Refuse" | `refuse` (Slack: "Reject") |
| The conversation | (no name) | `log` in the command, "The transcript" in its help, `/transcript` in the address |
| A message's turn | (none) | "operation", `operationId` |
| Did not end with an answer | "The run ended: …", or nothing for a stop | "unanswered: *reason*" |
| Archive | "Archive" | "Hide an agent and its children" |
| Changes | "Changes" | `diff` |
| A paired machine | not in the page | "runner", "outbound runner", "Mac/Rex runner daemon" |
| Web routing | not in the page | "network", "web routing", `route` |
| The sandbox | "Desktop" is its only door | "sandbox", "container", "machine" (in `setups`) |

Source: `cli/cloud-agents.ts` (cases `ls`, `status`; `toCliAgentRecord`), `src/agent.ts` (`status`), `src/protocol.ts`.

## Variants

| Variant | Set before | Changed during |
| --- | --- | --- |
| Device | No effect: there is no narrow or wide. Output is not wrapped or coloured and does not look at the terminal's width. `shell` alone needs a real terminal and sends its size (`cols`, `rows`). | `shell` follows a resize. Otherwise no effect. |
| The agent's state | Working: `send` queues, `send --steer` steers, `archive` is refused, `abort` and `stop` act. At rest: `send` starts a run; `abort` prints `{"aborted":true}` and changes nothing; `stop` still removes schedules, watches and portals, shuts the sandbox and sets `stopped`. Needs you (approval): `approvals`, `approve`, `refuse`; a question or failure is not visible as such. Stopped: any `send` starts it again. Archived: hidden from `ls` without `--all`; every command still works on it by id; `send` restores it alone. | A state change during `--wait` is not shown; only the operation settling ends the wait. |
| Whose agent | Own: everything. Shared to read: `status`, `log`, `diff`, `wait`, and `ls --shared` to find it (not `schedules`, `watches`, `egress`); others answer "403 its owner shared this agent to read only" or "403 only its owner can do this". Shared to prompt: also `send` and `abort`, not `stop`, `archive`, `share`, `shell`. Read from `src/sharing.ts`; not run with a second member. | The owner changing sharing mid-wait makes the next 25-second request fail with 404 or 403; the wait exits 1. Read only. |
| Kind of agent | `ls` indents children; `--tree` on `stop` includes them; `archive` and `restore` always include them; `mv` and `share` always include them. A runner agent (`--target runner:<id>`): no `--repo`, `--network`, `--profile`; `diff` says "This agent works on a runner; look at its files there."; `network` and `profile` answer "409 not a sandbox". In a project: `start --project` starts in its repository. | No effect. |
| Keys held | Not applicable: the terminal's own keys only. Enter runs the command. Ctrl+C ends the invocation (see below). In `shell` every key, Ctrl+C included, goes to the remote shell. | Ctrl+C during `--wait`: exit 130, the agent goes on. |

## Cancel and interrupt

The CLI has no "before it becomes a run" that lasts: the request is sent as soon as Enter is pressed. The left column is the moment between Enter and the printed id (at most 60 s); the right column is a `--wait` or `wait` in progress.

| Event | Before it becomes a run (the request is in flight) | While the agent works (`--wait` holds the terminal) |
| --- | --- | --- |
| Stop | Ctrl+C: exit 130; the message may or may not have arrived and nothing says which. | Ctrl+C ends the wait only (seen: exit 130, `ls` still `[running]`, `status` still shows the operation `running`; `wait <id> <op>` later picked it up and printed the answer). To stop the agent: `abort <id>` or `stop <id>` from another terminal; the wait then prints "unanswered: aborted" and exits 0. |
| Sending another message meanwhile | Not possible in the same terminal. | From another terminal: `send` queues behind the run, `send --steer` steers it (both seen as `queued` in `status`). The first wait returns when its own operation settles, before the queued one is answered. `abort` withdraws both (seen: neither is in `log` afterwards). |
| Going elsewhere | Not applicable. | Another terminal, or Ctrl+C and come back with `wait <id> <operationId>` (the id was printed for this). Closing the terminal ends the wait; the agent goes on. |
| The agent finishes, asks or fails meanwhile | Not applicable. | Finishes: the answer is printed, exit 0. Asks: the same; nothing marks it as a question. Fails: "unanswered: *reason*", exit 0. |
| An approval or another agent's question arrives | No effect. | Nothing is printed. The wait goes on for as long as the approval is undecided (up to 24 h). The owner learns of it from Slack, the page or `approvals`. |
| The agent is woken by something else | No effect. | No effect on the wait; a wake's turn is a different operation. If it is running when `send` arrives, the message queues behind it and the wait covers both. |
| Reload | Not applicable. The nearest thing is running the command again: `send` then sends a second message (no key). | Run `wait <id> <operationId>` again: safe, repeatable, prints the answer if it has already settled. |
| Hidden or closed and shown again | Not applicable. | A laptop that sleeps mid-wait: the request in flight fails on waking with "fetch failed" or a timeout, exit 1 (read only). The agent goes on. |
| The network is lost | "fetch failed" on stderr, exit 1 (seen against an address with no server). No retry. After 60 s without an answer: a timeout error, exit 1. | The next request fails: "fetch failed", exit 1. No retry, no backoff, unlike the page's stream. The operation id on screen is what is left to resume with. |
| The sign-in runs out | "GET /agents: 401 unauthorised", exit 1 (seen with a wrong token). Tokens do not expire by themselves; one ends when revoked or its user is disabled. Nothing suggests `config`. | The next 25-second request answers 401; the wait exits 1. |
| Second device or tab, another member | No effect. | The page shows the CLI's message as the owner's own bubble (a queued one with "Queued"). Stopping from the page ends the wait with "unanswered: aborted". Two terminals can wait for the same operation; both print the answer. |
| The target changes underneath | Archived: `send` restores it. Renamed, moved: no effect (the id is the handle). | Archiving is refused while it works. Stopped by its parent or by `stop`: "unanswered: aborted". Sandbox replaced: no effect on the wait. |
| The window changes | No effect. | No effect (`shell`: the remote size follows). |

## Interactions with other systems

**Access and sharing.** The token is a person: every command acts as that member. `share`, `projects set --sharing` and `workspace sharing` are the three levels the page has. `ls --shared` adds other members' shared agents, marked "*owner*'s, to view"; without it they are absent, and there is no way to list only them.

**What is kept, and where.** On the owner's machine: `~/.config/cloud-agents/config.json` (`{"url", "token"}`, file mode 0600, directory 0700; seen), and after `runners add --save` one file per runner under `~/.config/cloud-agents/runners/<id>.json` with the address, id, runner token and working directory, same modes. The token is stored in clear text. `CLOUD_AGENTS_URL` and `CLOUD_AGENTS_TOKEN` override the file when both are set. Nothing else: no history, no last agent, no drafts, no operation ids. On the Worker: everything else.

**Parents and children.** `ls` is the only tree; it indents by generation and shows a child whose parent is not in the listing as a root. `archive`, `restore`, `mv`, `share` take the family; `stop` takes it only with `--tree`; `abort`, `send` take one agent. A person's `send` to a child makes that child's run *owed*.

**Archived agents.** Hidden from `ls` unless `--all`, where they carry the word `archived` after the run state. Seen: archiving a child alone leaves it indented under its listed parent in `ls --all`; a `send` to an archived child of an archived parent restores the child only, and `ls --all` then shows a listed child under an archived parent, while plain `ls` shows that child as a root.

**Offline and reconnection.** None. Every request fails once and the command exits 1. Only `runner start` reconnects (1 s doubling to 30 s).

**Other devices and members.** No command watches. A change made elsewhere is seen at the next `ls`.

**Notifications and unread.** The CLI neither reads nor writes *seen*. Nothing read here clears *unread* or holds back the Slack or push alert. The CLI has no bell and prints nothing by itself.

**Slack, the command line and Pi.** Slack's `!ls` prints the same tree with the same words in brackets (without `archived` or sharing), but only the first 8 characters of the id, and the name in bold. Slack's commands act on the agent bound to the thread and take no id; the CLI requires the full 36 characters, so an id read in Slack cannot be used in the CLI. Slack's `!status` prints `busy=`, `sandbox=`, `cost=` from the same object `status` prints whole. Slack's `!stop` is the CLI's `stop`. Pi and the page share a list model the CLI does not use.

**Phone and desktop.** Not applicable.

**Keyboard and assistive technology.** Plain text, no colour, no cursor movement, no spinner: a screen reader reads it as written. `ls` lines are long (a 36-character id first), so the state word is heard after the id.

## What the CLI can do that the page cannot, and the reverse

Only in the CLI (the page's API file `web/api.ts` has no call for these):

| Action | Command |
| --- | --- |
| Stop an agent at rest (remove its schedules, watches and portals, shut its sandbox, mark it `stopped`) | `stop <id>` |
| Stop one agent without its children | `stop <id>` without `--tree` (the page always sends `tree: true`) |
| Queue a typed message behind a working run | `send` without `--steer` |
| Wait for one answer and get it as text | `send --wait`, `wait` |
| The whole conversation as text; SQL over all conversations | `log`, `sql` |
| A terminal in the sandbox | `shell` |
| Save, stop, or roll back the sandbox | `checkpoint-sandbox`, `stop-sandbox`, `use-previous-backup` |
| Web routing and Chrome profiles | `network`, `profile`, `profiles`, `start --network --profile` |
| Network limits at start | `start --allow-domain … / --no-internet` |
| Runners: pair, revoke, run, start an agent on one | `runners`, `runner start`, `start --target runner:<id> --cwd` |
| The egress log | `egress` |
| Tokens; the personal instructions file; kept setups; jobs; Slack credentials | `tokens`, `instructions`, `setups`, `jobs`, `slack-config` |
| See the run state `stopped`, and whether the sandbox is awake | `ls` |
| Decided approvals | `approvals --all` |

Only in the page (no CLI command; several have a route the CLI does not call):

| Action | Route, if any |
| --- | --- |
| See unread, needs you, the status line, suggested replies, landings, the mark | all in `GET /agents`, which `ls` reads and discards |
| Mark read or unread | `POST /agents/<id>/seen` |
| Pin | `POST /agents/<id>/pin` |
| Rename | `POST /agents/<id>/name` (the CLI can name only at `start`) |
| Change model or thinking of an existing agent | `POST /agents/<id>/settings` (the CLI sets a model only at `start`, and thinking never) |
| Compact the conversation | `POST /agents/<id>/compact` |
| Attach a file to a message | `POST /files` (the CLI only lists and downloads) |
| Replies, "Ship", "Review", "Yes"/"No" from the list | messages; the CLI can type the same words with `send` |
| Search across agents | `GET /search` (the CLI has `sql` instead) |
| Usage by day and model; subscription limits | `GET /usage-report`, `GET /limits` |
| Portals, the Desktop | — |
| Drafts, web push | — |
| Start an agent with a thinking level, files, or sharing | fields of `POST /agents` the CLI does not send |

## Edge cases

- **Words starting with `--` vanish from messages.** Seen: `send --wait <id> please explain the --steer flag and --force too` delivered "please explain the flag and too", and because `--steer` was among the words the message was also sent as a steer. `--wait`, `--steer`, `--all`, `--tree` and every option name are taken wherever they stand in the text; any other `--word` is dropped. A bare `--` is dropped too and protects nothing. Quoting the whole text as one argument avoids it only if the argument does not itself start with `--`.
- **An option's value is taken out of the text.** `start fix --name of the function` names the agent "of" and sends "fix the function" (read from `option`).
- **Standard input is not read by `send` or `start`.** Seen: `echo "piped text" | cloud-agents send --wait <id>` sent an empty message. Only `secrets set` and `creds key` read a pipe.
- **An empty message is accepted** and starts a run (seen).
- **`wait` exits 0 whatever happened.** A script cannot tell an answer from "unanswered" except by reading the text, and an answer that begins with "unanswered:" is indistinguishable.
- **`start --model bogus/model`** creates the agent, prints its line, and fails afterwards: `ls` shows `[failed]` with no cost; `start --wait` prints "unanswered: no_model", exit 0 (seen).
- **`approve` with a wrong or already decided key** answers `POST /approvals/zzzz: 500 No pending approval zzzz` (seen): a mistake of the owner's reported as a server error.
- **`stop` on an agent at rest with a schedule** removed the schedule without saying so: the output was `{"stopped":["…"]}` and `schedules` then printed `[]` (seen).
- **Lists that are silent when empty:** `ls`, `projects`, `tokens`, `profiles`, `jobs`, `watches`, `connector-tools` print nothing; `approvals`, `files`, `runners`, `secrets`, `egress` print a sentence; `schedules`, `setups` print `[]` (all seen).
- **Three output styles.** Tab-separated lines (`ls`, `projects`, `whoami`…), compact JSON (`abort`, `stop`, `archive`, `restore`, `network`, `stop-sandbox`), pretty JSON (`status`, `schedules`, `checkpoint-sandbox`). There is no `--json` flag and no way to get `ls` as JSON.
- **Errors carry the request**, not the command: "POST /agents/…/archive: 409 still running: say hello world". `download` alone prints the raw body: `GET /files/nofile: 404 {"error":"no such file"}` (seen).
- **A wrong sub-command of `projects` or `workspace`** prints the whole 112-line usage on stderr (seen); `jobs`, `runner`, `secrets`, `config`, `profiles`, `start` print a one-line usage of their own.
- **`mv` and `projects`** count differently: "2 agents in alpha, private" then `projects` shows "1 agents" (seen: a parent and its child).
- **`login` without a terminal** asks its question, gets no answer and dies with Node's "Warning: Detected unsettled top-level await", exit 13 (seen).
- **Times** are UTC ISO strings (`ls`: to the minute; `log`: to the millisecond; `schedules`: Unix milliseconds), never local or relative, where the page shows "5m", "3h".
- **`ls` cost** is omitted when zero, so a line has between one and five words inside the brackets and cannot be split on spaces reliably.
- **A partial answer survives `abort` in `log`.** Seen: after aborting a 600-word echo, `log` held an `[assistant …]` entry cut off after about 75 words.
- **Every request has a 60 s limit**, `start` included. Whether a `start --repo` that takes longer than that on the Worker can time out on the owner's side while the agent is still created was not tried.

## Open questions and verification

Seen on the offline Worker (stand-in model, no containers, one member, no judge): `start`, `start --wait`, `send`, `send --steer`, `send --wait`, `wait` (running, done, aborted, not_found, no_model, repeated), Ctrl+C during a wait (SIGINT, exit 130, agent still `[running]`), `abort`, `stop`, `stop --tree`, `stop` at rest with a schedule, `archive` (refused while running and while waiting for approval), `restore`, restore by `send`, `ls`, `ls --all`, `ls --shared`, `status` in every state reached, `log`, `diff` ("Nothing recorded yet."), `sql`, `approvals`, `approvals --all`, `refuse` with a reason, `approve` with a bad key, `share`, `projects add/set/rm`, `mv`, `workspace`, `whoami`, `users add/disable`, `tokens create`, `runners add/revoke`, `runner start` without a token, `network`, `profile`, `checkpoint-sandbox`, `stop-sandbox`, `use-previous-backup`, `egress`, `files`, `download` of a missing file, `secrets set` from a pipe, `login`, `connectors`, `connect`, `instructions`, `setups`, `config` and the file it writes, the three configuration errors, a wrong token, an unreachable server, piping.

Only read: `shell` in a live session (no container offline, and no terminal in the harness), `runner start` connected, `download` of a real file, `diff` with changes, `ls --shared` with a second member, the `sandbox` word in `ls`, a question or landing (the stand-in has no judge and no GitHub), a 24-hour wait, the 60 s timeout, what the page shows for an answer read in the CLI.

Tests: there is no unit test of the CLI's parsing or output. `test/offline.e2e.test.ts` and `test/agent.e2e.test.ts` each spawn `cli/cloud-agents.ts runner start`; `test/network.test.ts` covers `cli/network.ts`; `test/agent.e2e.test.ts` imports `openAuthenticatedWebSocket` from `cli/runner.ts`. Nothing tests `send`, `wait`, `ls` or any message a person reads.

`main` at `39a2ca0` has no change under `cli/` since `503c472`.

Looks wrong (each is in [raw/cli.md](../raw/cli.md)):

- Words beginning with `--` are silently cut from messages and tasks, and can switch a message to a steer.
- `wait` and `--wait` exit 0 for aborted, failed and unknown operations.
- `--wait` shows nothing while the agent works and nothing when it is parked on an approval.
- `ls` reads unread, needs you, the status line, replies and pending approvals and prints none of them; an agent that asks is `[idle]`.
- `status` does not print the run state; `stopped`, `archived` and `waiting_approval` cannot be told from it.
- `send` to a working agent queues by default where the page steers; the output does not say which happened or that the agent was busy.
- `stop` on an agent at rest destroys schedules and watches with no word and no confirmation.
- Reading an answer in the CLI does not mark it seen.
- `send` takes no standard input and accepts an empty message.
- `abort`'s help calls it "Stop"; `stop`'s help does not mention schedules, watches or portals.
- A bad approval key is a "500".
- Full 36-character ids are required everywhere; names and prefixes are not accepted, though Slack prints 8 characters and `approve` accepts a key prefix.
- No `--json`; three output styles; empty lists print nothing, a sentence, or `[]`.
- A resend after a network failure can deliver the message twice.
- The token sits in clear text in `config.json`; a half-set environment is ignored silently.

Verified against tmustier/cloud-agents commit `503c472`
