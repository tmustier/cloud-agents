# Raw: the command line (`cli` cluster)

Hand-back for [interfaces/cli.md](../interfaces/cli.md). "Seen" means run on the offline Worker (`npm run dev:offline`, `CLOUD_AGENTS_URL=http://localhost:8788 CLOUD_AGENTS_TOKEN=offline node cli/cloud-agents.ts …`), in a non-interactive shell, on 2026-12-26. The CLI has no sizes; "at what size" does not apply.

## Triage candidates

### CLI-1 Words that start with `--` are silently cut out of a message or task, and can change how it is delivered
- **Where:** `cloud-agents send <id> <text...>` and `start <task...>`.
- **What happens / expected:** `send --wait <id> please explain the --steer flag and --force too` delivered "please explain the flag and too", as a steer. Expected: the text as typed, or a refusal.
- **Reproduce:** the command above; then `log <id>`.
- **Why:** `cli/cloud-agents.ts` `flag()` removes `--steer` / `--wait` wherever they stand (`args.indexOf`), `option()` removes a name and the word after it wherever they stand (`start fix --name of the function` names the agent "of"), and `positional()` drops every remaining argument that starts with `--`, a bare `--` included.
- **Severity:** high (silently different from what was typed; an agent is told something else). **Fix.**
- **Status:** seen.

### CLI-2 `wait` and `--wait` exit 0 when the agent did not answer
- **Where:** `send --wait`, `start --wait`, `wait`.
- **What happens / expected:** "unanswered: aborted", "unanswered: no_model", "unanswered: not_found" all print on standard output and exit 0. Expected: a non-zero exit, and the line on standard error, so a script can tell an answer from none.
- **Reproduce:** `start --model bogus/model --wait hi; echo $?` → 0. `wait <id> nonsense-op; echo $?` → 0.
- **Why:** `waitFor` prints with `console.log` in both branches and returns.
- **Severity:** medium. **Fix.**
- **Status:** seen.

### CLI-3 `--wait` shows nothing while the agent works, and nothing when it is parked on an approval
- **Where:** `send --wait`, `start --wait`, `wait`.
- **What happens / expected:** the terminal sits on the operation id for the length of the run: no step, no time, no partial answer. If the run (or the run ahead of a queued message) waits for an approval, the wait hangs for up to 24 h with no hint. Expected: at least the current step and "waits for your approval: `cloud-agents approvals`".
- **Reproduce:** start an agent that calls a gated tool (`start $'send it\n/tool_search {"query":"superhuman send email"}\n/superhuman__send_email {"to":"a@example.com","body":"Hello"}'`), then `send --wait <id> are you there`.
- **Why:** `waitFor` loops on `GET /agents/<id>/wait/<op>?timeout=25000` and ignores everything but the final status; the Worker's 202 body is only `{"status":"running"}` (`src/index.ts`, the `wait` route).
- **Severity:** medium (a dead end for someone who does not know to look elsewhere). **Product call.**
- **Status:** seen.

### CLI-4 `ls` cannot show an agent that needs the owner; it reads the facts and prints none
- **Where:** `ls`.
- **What happens / expected:** an agent that asked a question, one that is unread, one that finished, one stopped with Stop and one that never ran are all `[idle …]`. The Worker's row carries `unread`, `needsYou`, `activity` (the status line and the current step), `replies`, `pendingApprovals`, `saidThrough`, landings; `toCliAgentRecord` parses `activity` and `pendingApprovals` and the `ls` case prints neither. A working agent's current step is also not shown.
- **Reproduce:** `ls` at any time; compare the same agents on the page.
- **Why:** `cli/cloud-agents.ts` case `ls` builds the line from `status`, `archivedAt`, `sandbox`, `usageCost`, `access`/`sharing`, `createdAt`, `model`, `name` only. Not seen for a real question: the offline stand-in has no judge.
- **Severity:** medium (the list is the CLI's only overview and hides the one thing it is opened for). **Product call.**
- **Status:** seen for working / approval / idle / failed / stopped / archived; read only for question, unread, landings.

### CLI-5 `status` does not print the run state
- **Where:** `status <id>`.
- **What happens / expected:** the help says "Busy state, sandbox, failures and spend". The output has `busy: true|false` and `runFailure`; it has no `status` word, so `waiting_approval` looks like working (`busy: true`), and `stopped`, `archived` and `idle` are all `busy: false`. A run ended by `abort` shows `"runFailure": {"reason": "aborted"}` although `ls` says `[idle]` and the product says a stopped run is not a failure. Expected: the same word `ls` prints, and the archive flag.
- **Reproduce:** `stop <id>; status <id>`; `abort <id>` on a working agent; `status <id>`.
- **Why:** `status` prints `Agent.status()` (`src/agent.ts`), which is the agent's own view; the run state is derived in `Control` (`deriveAgentRunState`) and only `GET /agents` returns it.
- **Severity:** medium (same thing, two vocabularies in two neighbouring commands). **Fix.**
- **Status:** seen.

### CLI-6 `send` to a working agent queues by default, the reverse of the page, and does not say the agent was busy
- **Where:** `send`.
- **What happens / expected:** the page's message box always steers a working agent; `send` queues unless `--steer`. In both cases, and for an agent at rest, the only output is a UUID. The Worker's answer includes `accepted` (true = started a run), which the CLI discards.
- **Reproduce:** send a long message, then `send <id> x` and `send --steer <id> y`; `status` shows both as `queued`.
- **Why:** case `send` posts `{text, steer}` and prints `result["operationId"]`; `Agent.deliver` maps `steer` to `whenBusy`.
- **Severity:** medium (inconsistent default between interfaces). **Product call.**
- **Status:** seen.

### CLI-7 `status` shows a steered and a queued message identically
- **Where:** `status` → `pending`.
- **What happens:** both are `{"status": "queued"}`. Nothing in the CLI distinguishes "will be read at the next step" from "will wait for the run to end".
- **Why:** `harness.pending()` reports `queued` for both (`src/agent.ts` `status`).
- **Severity:** low. **Fix.**
- **Status:** seen.

### CLI-8 `stop` on an agent at rest destroys its schedules and watches without a word
- **Where:** `stop <id>`.
- **What happens / expected:** an agent at rest with a schedule: `stop` printed `{"stopped":["…"]}`; `schedules` then printed `[]`. The help says "Abort an agent and stop its sandbox". Expected: the help and the output to say what was removed, or a refusal to do it silently.
- **Reproduce:** `start $'plan\n/schedule {"action":"add","in_minutes":600,"message":"wake up"}'`; wait; `stop <id>`; `schedules <id>`.
- **Why:** `Agent.stop` calls `schedules.remove()`, `portals.close()`, `unwatch` unconditionally; the route returns only ids and warnings.
- **Severity:** high (loses work set up to happen later; not undoable; not said). **Product call** on behaviour, **fix** on the words.
- **Status:** seen (schedule). Watches and portals read only.

### CLI-9 `abort`'s help calls it "Stop"; three different commands stop three different things
- **Where:** usage text.
- **What happens:** `abort` = "Stop the agent's current work"; `stop` = "Abort an agent and stop its sandbox"; `stop-sandbox` = "Save and stop the agent's container now". Each help line uses the other command's verb. `abort` on an agent at rest prints `{"aborted":true}`.
- **Why:** `USAGE`; the `abort` route returns `{aborted: true}` unconditionally.
- **Severity:** low (copy), but it is the same "Stop means two things" confusion as the page's. **Fix.**
- **Status:** seen.

### CLI-10 Reading an answer in the CLI does not mark it seen
- **Where:** `send --wait`, `wait`, `log`.
- **What happens / expected:** the owner reads the answer in the terminal; the page still shows the agent unread, and a question's Slack and push alert still fires 15 s after judging. Expected: an answer delivered to the person who asked for it and waited for it counts as seen, as it does for a Slack thread ("already told").
- **Why:** the CLI never calls `POST /agents/<id>/seen`; `attentionOf` (`src/outcome.ts`) knows only `seen_through`.
- **Severity:** medium. **Product call.**
- **Status:** read only (the offline Worker has no judge and the page was not opened beside the CLI).

### CLI-11 `send` ignores standard input and sends an empty message instead
- **Where:** `echo text | cloud-agents send <id>`; `send <id>` with nothing after it.
- **What happens / expected:** an empty message is delivered and starts a run. Expected: read the pipe, or refuse with a usage line.
- **Reproduce:** `echo "piped text" | cloud-agents send --wait <id>`; `log <id>` shows `[user …]` with nothing under it.
- **Why:** case `send` uses `words.join(" ")` with no check; the route requires only `typeof text === "string"`.
- **Severity:** medium (a wasted, confusing run; long prompts cannot be piped). **Fix.**
- **Status:** seen.

### CLI-12 A wrong or already used approval key is reported as a server error
- **Where:** `approve <key>`, `refuse <key>`.
- **What happens:** "POST /approvals/zzzz: 500 No pending approval zzzz". Also after an approval was decided elsewhere.
- **Why:** the approvals route throws rather than answering 404/409.
- **Severity:** low. **Fix.**
- **Status:** seen.

### CLI-13 The CLI's word for refusing an approval is the third in the product
- **Where:** `refuse` (CLI), "Refuse" (page), "Reject" (Slack).
- **Note:** the CLI and the page agree; Slack is the odd one. The foundations say the CLI's word is `deny`; it is not (see Corrections).
- **Severity:** low. **Fix** (in Slack).
- **Status:** seen.

### CLI-14 Agents can be addressed only by a 36-character id
- **Where:** every command with `<id>`.
- **What happens / expected:** `status 262f20db` and `send Mailer hi` answer "404 no such agent". Slack prints 8-character ids, `approve` accepts a key prefix, projects are addressed by name. Expected: a prefix or a name to work, or at least the same id form everywhere.
- **Why:** `reachAgent` looks up the exact id.
- **Severity:** medium (every action needs an `ls` and a copy-paste). **Product call.**
- **Status:** seen.

### CLI-15 No machine-readable output and three output styles
- **Where:** all commands.
- **What happens:** tab-separated text (`ls`, `projects`, `runners` …), compact JSON (`abort`, `stop`, `archive`, `restore`, `network`, `stop-sandbox`, `watches --stop`), pretty JSON (`status`, `schedules`, `setups`, `checkpoint-sandbox`). No `--json`. `ls`'s bracket holds one to five space-separated words depending on state. Empty lists print nothing (`ls`, `projects`, `tokens`, `profiles`, `jobs`, `watches`, `connector-tools`), a sentence ("Nothing waiting.", "No files.", "No runners paired.", "No secrets.", "No egress events logged."), or `[]` (`schedules`, `setups`).
- **Severity:** low. **Product call.**
- **Status:** seen.

### CLI-16 Repeating `send` after a failure can deliver the message twice
- **Where:** `send` when the network drops between the request and the answer.
- **What happens:** "fetch failed", exit 1, no way to know whether it arrived; a second `send` is a second message. The page sends a key so that a retry counts once.
- **Why:** case `send` puts no `id` in the body.
- **Severity:** medium. **Fix.**
- **Status:** read only.

### CLI-17 No retry anywhere; a long wait dies with the first network blip
- **Where:** `--wait`, `wait`.
- **What happens:** one failed request ends the wait with "fetch failed", exit 1 — the same exit code as a refusal. The agent is unaffected and the operation id on screen is the only way back.
- **Why:** `api()` has no retry; `waitFor` does not catch.
- **Severity:** low. **Fix.**
- **Status:** "fetch failed" seen against a dead address; mid-wait read only.

### CLI-18 `start` with an unknown model creates a failed agent instead of refusing
- **Where:** `start --model bogus/model`.
- **What happens:** the line `…⇥hi⇥bogus/model` is printed, exit 0; `ls` shows `[failed]`. The page's settings route refuses an unknown model with "no such model". Expected: the same refusal.
- **Why:** `POST /agents` takes `body.model` as given (`src/index.ts`), `POST /agents/<id>/settings` checks `modelOptions`.
- **Severity:** low. **Fix.**
- **Status:** seen.

### CLI-19 The configuration is all-or-nothing and silent
- **Where:** `CLOUD_AGENTS_URL`, `CLOUD_AGENTS_TOKEN`, `~/.config/cloud-agents/config.json`.
- **What happens:** with only one variable set the environment is ignored and the file is used, with no word; so `CLOUD_AGENTS_URL=http://localhost:8788 cloud-agents stop …` acts on the production Worker in the file. The token is stored in clear text (mode 0600). `config` accepts anything and does not check it.
- **Why:** `loadConfig`: `if (url && token)`.
- **Severity:** medium (an action can land on a different installation than the one named). **Fix.**
- **Status:** the file and its modes seen; the half-set case read only.

### CLI-20 Errors name the HTTP request, not what the owner did
- **Where:** every refusal.
- **What happens:** "POST /agents/8d71…/archive: 409 still running: Mailer" for an agent that is waiting for an approval; "GET /agents: 401 unauthorised" with no pointer to `config`; "fetch failed" for an unreachable server; `download` prints raw JSON.
- **Severity:** low (copy). **Fix.**
- **Status:** seen.

### CLI-21 `--tree` is opt-in for `stop` and implicit for `archive`, `restore`, `share`, `mv`
- **Where:** those commands.
- **What happens:** `stop <parent>` leaves children running; `archive <parent>` takes children (and is refused if one is busy). The page's stop always takes the tree.
- **Severity:** low (inconsistency). **Product call.**
- **Status:** seen.

### CLI-22 `login` without a terminal dies with a Node warning
- **Where:** `login anthropic < /dev/null`.
- **What happens:** "Warning: Detected unsettled top-level await at …cloud-agents.ts:1309", exit 13.
- **Severity:** low. **Fix.**
- **Status:** seen.

### CLI-23 `mv` echoes the project name as typed, and counts differ
- **What happens:** `mv <parent> alpha` → "2 agents in alpha, private" (project is "Alpha"); `projects` → "Alpha … 1 agents".
- **Severity:** low (copy). **Fix.**
- **Status:** seen.

### CLI-24 A message to an archived child of an archived parent leaves a listed child under an archived parent
- **Where:** `send` to an archived agent; `ls`, `ls --all`.
- **What happens:** the child alone is restored. `ls --all` shows it indented under `[stopped archived]`; plain `ls` shows it as a root. Same root cause as the page's "a message restores one agent".
- **Severity:** low here. **Product call** (already in agent-states).
- **Status:** seen.

### CLI-25 Nothing tests what the CLI prints or how it parses
- **Where:** `test/`.
- **What happens:** the only tests that touch `cli/` spawn `runner start` and unit-test `cli/network.ts`. CLI-1, CLI-2 and CLI-11 would each be caught by a one-line test.
- **Severity:** low. **Fix.**
- **Status:** read (grep of `test/`).

## State machines

### C1 An invocation that waits (`waitFor`)
- **Where:** `cli/cloud-agents.ts` `waitFor`, `api`; `src/index.ts` the `wait` route; `src/agent.ts` `wait`.
- **States:** request in flight (≤ 25 s held by the Worker, 60 s limit on the client) → answered "running" (202) → in flight again … → "done" (prints text) | anything else (prints "unanswered: *reason*") | request failed (throws, exit 1) | process killed (exit 130).
- **Made from:** a bare `for (;;)` and the response's `status` string.
- **Smells:** no state for "parked on an approval", "queued behind another run", "the agent is gone"; "done" and "unanswered" exit alike; any status the CLI does not know (a future one) is printed as "unanswered: unknown". No backoff or retry, no total limit.

### C2 An operation, as the CLI can observe it
- **Where:** `status` → `pending[]`; `wait`.
- **States:** not known to the agent (`not_found`) · `queued` (behind a run; steer or follow-up, not distinguished) · `running` · settled `done` with text · settled `unanswered` with reason (`aborted`, `no_model`, others from `pi-durable`) · withdrawn by a stop (read only).
- **Smells:** the first operation of an agent has the id `task:<agentId>`, which `start` uses internally and never prints, while `send` prints UUIDs; a settled operation disappears from `pending` and can be found again only by an id the owner kept.

### C3 Which Worker and whose token (`loadConfig`)
- **Where:** `cli/cloud-agents.ts` `loadConfig`; `runner start` has its own four-source resolution (flag, `CLOUD_AGENTS_RUNNER_TOKEN`, `runners/<id>.json`, `config.json`).
- **States:** both env vars → env; else file valid → file; else file missing → "Not configured…"; file malformed → "Invalid config in …".
- **Smells:** one env var set = ignored silently (CLI-19). `runner start` takes the URL from `CLOUD_AGENTS_URL` alone, so the two commands resolve the same variables differently.

### C4 Argument parsing
- **Where:** `option`, `repeatedOption`, `flag`, `positional`.
- **States:** none kept; but the order of calls is a hidden machine: each `option()`/`flag()` call mutates the argument array, and `positional()` runs on what is left. A command that forgets to consume an option leaves it to be dropped by `positional`.
- **Smells:** CLI-1. Unknown options are never reported.

### C5 A sign-in (`login`)
- **Where:** `cli/login.ts`; the Worker's `/logins`.
- **States:** started → waiting (one of: "Open *url*"; "Open *url* and type the code *code*"; a question asked on the terminal) → polled every 2 s → done ("Signed in to *provider*") | failed (the step's error or "The sign-in failed").
- **Smells:** a question with no terminal hangs (CLI-22); no timeout on the polling.

### C6 A terminal session (`shell`)
- **Where:** `cli/shell.ts`; `src/terminal.ts` (`TERMINAL_CLOSED`: exited 4000, elsewhere 4001, failed 4002).
- **States:** connecting ("Starting the sandbox…") → live (raw mode, keys forwarded, ping every 20 s) → closed: exited (the remote exit code) | elsewhere ("Opened elsewhere.") | failed (reason) | lost ("The connection was lost.").
- **Smells:** one viewer at a time: a second `shell` takes the session from the first. Exit code is 1 for every ending but a clean exit.

### C7 The runner daemon (`runner start`)
- **Where:** `cli/runner.ts` `runOutboundRunner`, `connectOnce`.
- **States:** starting → connected → disconnected → waiting 1 s, 2 s, … 30 s → connected …; stopping on SIGINT/SIGTERM.
- **Made from:** `stopping`, `activeWs`, `backoffMs`, a map of child processes per session.

### C8 A runner, as listed
- **States:** `online`, `offline`, `revoked` (stays listed for good; `start --target` answers "no active runner").

### C9 An approval, as listed
- **States:** "waiting until *time*" → `approved` | `refused` (shown only with `--all`); the decision's delivery is printed once in brackets at the moment of deciding ("(delivered)").
- **Smells:** expiry is not a listed state; an expired or decided key answers "500 No pending approval".

## Corrections

- **foundations/agent-states.md, "Names that differ": "Refusing an approval: … `deny` (CLI)".** The command is `refuse <key> [reason...]`; there is no `deny`. The page and the CLI agree on "refuse"; only Slack says "Reject".
- **foundations/agent-states.md, run-state diagram: "`[*] --> idle : opened without a task (Pi, CLI open)`", and foundations/objects.md, lifetimes: "or opened empty from Pi or the CLI".** The CLI has no `open` command and `start` without a task prints its usage line and exits 1. Only Pi (through `POST /agents` with a repository and no task) opens an empty agent.
- **foundations/agent-states.md, place-by-place table, CLI column.** Correct for `ls`, with additions: the bracket also holds `sandbox`, the cost, and sharing (`[idle $0.0025 shared to view]`, `[idle bob's, to view]`); "Archived … `[idle archived]`" can equally be `[stopped archived]` or `[failed archived]`. `status` uses a different vocabulary (`busy`, `runFailure`) and should have a column of its own or a note.
- **foundations/turn-model.md, "Stopping the run": "the turn's partial answer is lost".** After `abort` of a run that was streaming an answer, `log` showed an `[assistant …]` entry holding the part written so far (about 75 words of 600). It is kept in the transcript; whether the page shows it was not checked.
- **foundations/turn-model.md, "Stopping the run … The agent is at rest as `idle` … nothing is recorded as failed".** True of the run state; but `status` shows `"runFailure": {"reason": "aborted"}` for it, so the CLI does present a stopped run as a failure of a kind.
- **glossary.md, "Queue": "in practice queued messages come from other interfaces (… the CLI without `--steer` …)".** Confirmed, and worth stating more strongly: queueing is the CLI's default.
- **The brief for this cluster** named `transcript`, `deny` and `terminal` as commands. They are `log`, `refuse` and `shell`; `transcript` and `terminal` are the routes' names.
- **README.md, coverage table:** `interfaces/cli.md` is now `verified` (hands-on pass recorded in the document). Not edited by this cluster.
