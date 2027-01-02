# Antigravity as a cloud agent

## Why it is built this way

To use a Google Antigravity subscription with cloud agents, `agy` runs as the agent you talk to and behaves
like any other cloud agent (timeline, steering, stop, messages to other agents, schedules, files).

Google's [terms](https://antigravity.google/terms/) allow a subscription only in the unmodified Antigravity harness,
through its supported interfaces: "wrapping it with a third-party user interface (e.g., via agent client protocol),
calling it as a tool or subagent from another harness, using the Antigravity CLI in headless mode, or configuring it
through supported customization and extension mechanisms (such as custom agents, MCP servers, skills, rules, hooks,
plugins, or supported prompt extensions)". They prohibit using its OAuth tokens outside the runtime, modifying or
bypassing the runtime, and "repurposing the Antigravity harness to act as a raw model proxy for an external agent
loop". People report suspensions, one of them for `agy acp --agent` with a custom agent that strips the defaults.

So: `agy acp` runs in the sandbox with its own prompt, loop and tools. We never read or use its token ourselves, never
pass `--agent`, never strip its default components. We add to it only by MCP servers and its system-prompt append.

## The parts

1. **Tunnel** (done, `src/worker-tunnel.ts`, `leavesUntouched` in `src/egress-policy.ts`). A program in the sandbox
   that uses the proxy at `127.0.0.1:7421` (`container/desktop/browser-proxy.ts`, `HTTPS_PROXY`) has its connections
   to Antigravity's hosts carried as bytes, so Google sees the CLI's own TLS and no `CF-Worker` header. Because
   container outbound `Egress` runs in the container's own colo (which can spill to Frankfurt where Google rejects
   Cloudflare's egress IP), `Egress` forwards those tunnels to the agent's `Agent` Durable Object (`/antigravity-tunnel`),
   so TCP connections exit from the Durable Object's region.
2. **Bridge** (`src/antigravity/bridge.mjs`). One Node file without dependencies, written into the sandbox and run
   there. It starts `agy acp`, speaks ACP to it, serves our tools to it as an MCP server, and gives the agent's
   Durable Object a small HTTP interface. Contract below.
3. **Shadow loop** (Worker, `src/antigravity/provider.ts` and what it imports). A model provider `antigravity` whose
   "model call" is the next stretch of `agy`'s turn. How it works is below.
4. **Sign-in** (Worker and page). Models, with the existing `Logins` flow: a link to open, then the code.
   `agy login --no-browser` runs in a container through the tunnel. Its token files go from that sandbox to `Control`
   and from `Control` into sandboxes by the internal host `Egress` answers, as `--env` secrets do; never through an
   `Agent` or a transcript. `agy` gives up on a code after 5 minutes. Attempts share the machine but not a folder, a home
   or a process group, and `Control` stores only what comes with the newest attempt's ticket.

## Bridge contract

Run: `node bridge.mjs`. Environment: `BRIDGE_TOKEN` (required), `BRIDGE_PORT` (default 7431), `BRIDGE_HOST` (default
`0.0.0.0`, since the Worker reaches the port from outside the container, as it does the desktop's), `BRIDGE_DIR`
(state and logs, default `~/.antigravity-bridge`), `BRIDGE_CWD` (the workspace, default where it was started),
`AGY_BIN` (default `agy`), `AGY_ARGS` (extra arguments after the bridge's own, split at spaces, for tests). Every
request needs `Authorization: Bearer $BRIDGE_TOKEN`, because pages in the sandbox's Chrome can reach localhost;
without it the answer is 401. A request that is malformed gets 400 with `{ error }`. The bridge passes its whole
environment on to `agy`, `HTTPS_PROXY` included. `BRIDGE_EPOCH` names this start of the bridge, and with
`BRIDGE_MEMORY_URL` (and `BRIDGE_MEMORY_CA`, a certificate for it) it keeps a copy of the session there, see below.

- `GET /health` → `{ agy: "1.6.4" | null, session: string | null, turn: string | null, options, known?, protocol,
  isWarm }`. `agy` is null
  until `agy acp` has answered `initialize`, which the bridge asks at once when it starts. `options` is null until
  a session exists, then what `agy` offers: `[{ id, current, values: [{ value, name }] }]` with the ids `model`,
  `thought_level` and `mode`. That is the only place the models of the account can be read from. `protocol` is
  `PROTOCOL` in `bridge.mjs`, and `isWarm` says that `agy` made a model request in the last 30 minutes. The Worker
  replaces a bridge whose code is older between turns only when its protocol differs or it isn't warm, as a new
  `agy` mostly reads all of the conversation anew (below); bump `PROTOCOL` for a change the Worker needs at once.
- `POST /turns` `{ id, prompt, history?, missed?, model?, effort?, instructions?, tools }` → `{ turn, from }`. The turn's
  events are those after `from`.
  `id` makes it safe to repeat: a known id changes nothing and answers the same, also after the turn has ended and
  after a restart. Only a turn that failed before `agy` took its prompt (`unheard`, or nobody signed in) is run anew. `prompt` is ACP content blocks. `tools` are ours, `[{ name, description, inputSchema }]`, served
  to `agy` by MCP from then on. `instructions` is appended to `agy`'s system prompt when a session is made or taken
  up again. `history` is the conversation so far as text; it is used only when the session has to be made anew (a
  replaced sandbox, an agent that used another model before, a session `agy` no longer has), and then goes in front
  of the prompt as a text block. So leave it out or empty for the first message of a conversation. `missed` is what
  another model did since `agy`'s last turn, or what an older copy of the session lacks, used instead when the session is an old one. `model` and
  `effort` are matched against the values or names in `options`, whatever the case; a model `agy` does not offer
  ends the turn with an error that lists those it offers, an effort it does not offer is left as it is. While
  another turn runs, the prompt steers it (ACP does this) and joins that turn: `turn` is the running one's. While a
  cancelled turn is ending, the answer waits for that, as a prompt that joined it would be lost.
- `GET /events?after=<seq>&wait=<ms>` → `{ events }`, waiting up to `wait` for the first one. Each event has `seq`
  (from 1, never reused), `turn` and `type`:
  - `text` `{ text }` and `thought` `{ text }`: pieces as they come.
  - `tool` `{ id, first, title, kind, input, status, output? }`: a tool `agy` runs itself; again whenever it changes,
    `first` being the `seq` of its first event, with
    `status` `running`, `done` or `failed`. `output` is text: what `agy` shows for the call, a unified diff with line
    numbers for file edits/writes, or else its raw output. A tool still `running` when the turn ends gets a last event
    with `failed` before the `end`, so every tool is closed.
  - `call` `{ id, name, arguments }`: `agy` called one of ours and waits for `POST /results`. If the turn ends
    first, `agy` is told so as the tool's error.
  - `result` `{ id }`: that call was answered.
  - `usage` `{ used?, size?, usage?, request?, about? }`: emitted on each `usage_update`. `used` is the size of the
    request just made (what it read and wrote, which is also what the context holds), `size` the model's context
    window, and `usage` with `request: true` that one model request's count. Before `end` come any counts that the
    stream left out, with `about`: `answer` for what the answers to the turn's prompts counted beyond it, `database`
    for requests agy wrote down in its conversation database and did not tell. A turn after a compaction between
    turns begins with the compaction's request, `request: true, about: "compaction"`.
  - `session` `{ session, agy?, why?, changed?, where?, bytes? }`: what became of the session as the turn began, when
    it was more than going on. `resumed` by a new `agy`, which `agy` says why it was started (the bridge started, or
    `agy exited (…)`), as it was opened, with `changed`, `where` and `bytes` when what changed since was told in front
    of the prompt, or with `changed` and `why` when it took the changes whole; `new`, made anew and told the conversation so far, with `why`; `applied`, opened again in the
    same `agy` with new instructions or tools (`changed`), which makes it read all of the conversation anew, with
    `why`; `told`, changes told in front of the prompt instead, `bytes` long. `where` is the heading or tag of the part
    of the instructions that changed first. The first session of a conversation has none.
  - `end` `{ stop, error?, code?, failure?, interrupted?, usage?, used?, size? }`: `stop` is `end`, `cancelled`, `refused`, `length` or `error`. `error`
    is the message and `code` the ACP error code when `agy` answered an error: nobody signed in is
    `{ stop: "error", error: "Authentication required", code: -32000 }`. `usage` has the turn totals of `inputTokens`,
    `outputTokens`, `totalTokens`, `thoughtTokens`, `cachedReadTokens` and `cachedWriteTokens`: the sum of its
    `usage` events. `checked` compares the requests the stream told with those agy wrote down:
    `{ requests, agrees, database?, stream?, streamRequests? }`, the last three when they differ, or `{ error }`.
    `interrupted` is true when the bridge was started again while the turn ran.
- `POST /results` `{ id, text, content?, isError? }` → `{ delivered }`; answers that `call` (with optional structured
  text/image MCP `content` blocks). Repeating it changes nothing and answers the same. `delivered` is false for a call
  whose turn ended before it was answered, and for one that took longer than the 3 minutes after which `agy` gives a
  call up: the bridge then tells `agy` after 170 seconds that it still waits, and the result goes with the next prompt. An id no `call` event had is 404.
- `POST /compact` → `{ compacted, used?, size? }`; runs `/compact` on the open ACP session between turns.
- `POST /cancel` → `{}`; cancels the running turn; it ends with `stop: "cancelled"`. Without one it does nothing.
  Calls that wait for an answer get an error at once, and what `agy` still says is dropped. An `agy` that has not ended the turn after 10 seconds is
  stopped; the next turn starts it again.

In `BRIDGE_DIR`: `events.jsonl` (the events, one per line), `state.json` (the session, the turn ids, the tools),
`bridge.log`, `agy-acp.log` (`--log-file`) and `agy-stderr.log`. A bridge that is started again still has the
events, and ends a turn that was running with `stop: "error"`. It takes the ACP session up again when `agy` still
has it. When `agy` itself dies in a turn, the turn ends with `stop: "error"` and the next one starts `agy` again.

If `agy` continues a `NO_REPLY` with a generated `user` turn (`<USER_REQUEST>` and a sender header),
the bridge saves that output in `quarantined.jsonl` beside the logs, emits just `NO_REPLY` and starts a new
ACP session from Pi's history next time. The extra text is not a message from that sender.

### How a turn fails

ACP says nothing of most failures: `agy` 1.6.7 answers `session/prompt` with `end_turn`, and says what went wrong in a
message of its own that starts with `⚠`, as if the model had said it. What it writes down tells the two apart. A turn
that failed ends on a step of type 17 in the conversation's database, whose field 24.3 has what it shows (1), the cause
(2), the body Google's API answered (5) and the HTTP status (7, or 2 without one). Tries that `agy` made again by itself
(a lost connection: 8 in two minutes) are such steps too, without field 1. T3 Code found this
([`AntigravityTurnOutcome.ts`](https://github.com/pingdotgg/t3code/blob/main/apps/server/src/provider/acp/AntigravityTurnOutcome.ts),
MIT); `test/antigravity/agy-errors.json` has three steps as recorded.

So the bridge holds a message that starts with `⚠` back until it ends, leaves it out if it is `agy`'s own, and ends the
turn with `stop: "error"` and `failure` `{ message, cause?, http?, status?, reason?, model?, resetsAt?, verifyAt?,
stuck?, unavailable?, reached? }`. `reached` says that the model had answered in the turn before. Should a later `agy`
write its steps down in another way, a turn without a token whose only text starts with `⚠` still counts as failed.
`failure.ts` in the Worker says what becomes of each:

| What                                                | What happens                                                                                                                                        |
| --------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| A limit (429)                                       | "Rate limited", with when it resets. `ModelRetries` waits once, until then, if that is within 6 hours; the machine sleeps meanwhile.                |
| Overloaded (503)                                    | Tried again for up to 6 hours, as with other models                                                                                                 |
| Another 5xx, a 404 after an answer, no connection   | Tried again up to 5 times; `agy` is asked to go on from there                                                                                       |
| Nobody signed in (401)                              | The run ends and says so; the next one starts the bridge with the sign-in fetched anew                                                              |
| An account to verify                                | The run ends with Google's link                                                                                                                     |
| Saved media or thoughts that Google refuses (`stuck`) | A new session, once in a request, told the conversation as text and the message again, since the old one would fail each time                     |
| Not available in this location (`unavailable`)      | The run ends `unheard`, and a try again sends the prompt to a new session                                                                           |
| Anything else, such as a safety filter              | The run ends with what `agy` said                                                                                                                   |

A message of a person, another model and **Try now** end the wait and ask the CLI at once, as the limit may have been
raised meanwhile.

`stuck` is also a session whose last two turns each broke off before a word of an answer ("stream reading error:
unexpected EOF"): T3 Code saw sessions of 1.6.6 and 1.6.7 that never answered again after that.

### What agy does differently from what it says

Checked with `agy` 1.6.7 and the real conversations of 147 agents, after T3 Code's list of fixes:

- **Slash commands.** `agy` runs one that stands between spaces anywhere in a prompt, so "/plan" in a quoted sentence
  had it ask for its plan to be approved before any change. The bridge puts a word joiner (U+2060) after such a slash,
  for the names in `available_commands_update`. A command that begins a text stays one.
- **Exit codes.** A command that failed is `completed`; `rawOutput.exit_code` says that it failed, and the bridge
  calls it `failed`.
- **Models.** A session taken up again may name a model it isn't using, so the model is always set once after
  `session/new` and `session/resume`. An open session keeps the list of models it began with, so one that isn't in
  the list is tried before the turn is refused.
- **Subagents.** `agy` starts its own as conversations of their own and reports none of their tokens. Each has a
  database beside the session's, whose first step is of type 101 and names the sender. At the end of a turn the bridge
  adds up what the finished steps of these used since it last looked, and of theirs in turn, and posts it as a
  `usage` event `about: "subagents"`. What they use after the last turn of a session isn't counted.
- **Its checklist.** `update_steps` is shown as a call of our `plan` tool, so the agent's plan appears as with other
  models. A list of more than 12 steps stays a step of `agy`'s.
- **Images.** It refuses a prompt with more than 30 MB of them, so those beyond it are replaced by a note.
- **Limits.** Claude in Antigravity has limits of its own (`3p-5h` and `3p-weekly` in `agy usage --json`), and the page
  counts only those for an agent on Claude.

Toward `agy`: `agy acp --dangerously-skip-permissions --log-file …` (the documented flag for a sandbox) and nothing
else. ACP version 1 over stdio, no client file system or terminal (it uses its own tools), permission requests
answered with the allowing option, the model and thinking level by `session/set_config_option`, our tools as an
HTTP MCP server named `cloud` on the same port (`/mcp`, with the token), `session/resume` for a session it still
has (`session/load` if it could not resume, ignoring the replay).

Two things go in `_meta.antigravity` of `session/new`, `session/resume` and `session/load`. Google's pages don't
describe either; both are from the 1.6.4 binary:

- `systemPrompt: { append: "<instructions>" }`, sent only when `initialize` advertises `systemPrompt.append`. The
  binary's own messages name the shape: "Ignoring invalid systemPrompt in _meta.antigravity: missing 'append'
  key", "'append' key must be a string", "expected object".
- `eagerMcpServers: ["cloud"]`. Its changelog: client MCP servers load their tools "lazily through `call_mcp_tool`
  by default … Editors that need eager schemas can opt in via `_meta.antigravity.eagerMcpServers`". Ours are what
  makes it a cloud agent, so the model should see them (agent default, not requested). The changelog also warns
  that many eager tools "could exceed the customization token budget and drop tools"; if that happens, drop this.

Usage: `agy` emits `usage_update` after each model request (before the tool calls of its answer, after its text), with
`used` (that request's size), `size` (the context window, e.g. `1048576`) and `_meta.antigravity.turnUsage`: a running
total of the prompt being answered, which starts again from nothing for a prompt that steers the turn. The answer to
each `session/prompt` has that prompt's total. So the bridge counts a request as what the total grew by, or, when it
started again, as the total itself: `used` tells which, as it equals the request's own size (`requestOf`). At the end
of a turn it reads the requests agy wrote down in `~/.gemini/antigravity-cli/conversations/<session>.db` since the turn
began (table `steps`, field 9 of `metadata` and the tries again in field 28, as T3 Code reads them; a try that has the
same response id is the same request) and says in `checked` whether the two agree, adding what the stream left out.

Until 2 January 2027 the bridge took a steering prompt's running total for a step's count once it fell below the
totals before, and from then on counted the whole running total again at every request: a steered turn of ten requests
of 450,000 tokens booked 25 million. Messages of agy's turns before then are not corrected (see "Usage" below).

Instructions and tools: a session keeps what it was opened with. Opening it again with other instructions or tools
(`session/resume`, with the MCP server's address changed so that agy lists the tools again; it ignores
`notifications/tools/list_changed`) makes agy read all of the conversation anew. So while agy made a request in the
last 30 minutes, the bridge tells what changed in front of the next prompt: a unified diff of the instructions, and new
tools to be called with `call_tool`. It opens the session again with all of it once its cache would be gone anyway:
after 30 minutes without a request, after a compaction, or once what it told passes 16 KB. What the session was opened
with and told since is kept in `state.json` and in its memory (`given`), so that a new `agy`, on the same machine or
another, takes it up with exactly those and is told the rest the same way; the MCP server lists at each address the
tools the session was opened with there.

A new `agy` with the same session, instructions, tools and files reads all of it from the cache: 22 restarts of
`agy acp` with `session/resume` on 2 January 2027 all did, 20 of them after 30 seconds to 10 minutes with the
conversation alone, agy's home as a new machine has it, a new installation id or eager MCP tools, and 2 of a real
agent's bridge after a stop of its machine. Until then the bridge opened a session taken up again
with the instructions and tools of the turn, and 48% of requests after a machine stop of 5 to 30 minutes read nothing
from the cache, against 7% where agy went on running. A change to a rule file that agy reads itself, such as
`AGENTS.md` in the workspace, makes even a running `agy` read all of it anew. Tools that `tool_search` loaded are not given to the session at all:
`agy` calls them with `call_tool`, as it learnt from the search's answer.

Steering: each `POST /turns` in a running turn is one more `session/prompt`. The turn ends when `agy` has answered
all of them, with the stop of the last answer. agy 1.6.7 answers the earlier prompt as soon as another steers it; the
tests cover that and both other orders.

Tests: `test/antigravity-bridge.test.ts` runs the bridge against `test/antigravity/agy-stand-in.mjs`, which speaks
enough ACP to play a scripted turn.

## The shadow loop

`provider.ts` turns events into Pi's assistant messages, `conversation.ts` reads Pi's transcript for `agy`, `steps.ts`
is the tools that only wait, `machine.ts` starts the bridge, `models.ts` is the plan's models.

**One request of Pi** posts what `agy` has not heard yet (results of our tools, then each new message as a turn), and
streams events until `agy` runs a tool or its turn ends.
When its owner tries again after a failure the chat has shown (`KeptBridge.failure`), what `agy` never heard is sent
again, and otherwise it is asked to go on from there.

- *`agy`'s own tools.* The message ends with a call of our `bash`, `read` or `edit` when the step is one, so that every
  client shows it as such, and otherwise of the tool `antigravity`. Its id (`agy-<epoch>-step-<seq>-<end>`) makes the
  tool wait for that step at the bridge instead of running anything (`withSteps`). Other models are not told of the
  tool `antigravity`.
- *Our tools.* The message ends with a normal call, which Pi runs with approvals, parks and all. The id has the event.
- *At the same time.* Steps and calls that come within 300 ms of each other share a message, so calls run side by side.
  A step that is still running when a later call comes gives up waiting and says so: `agy` may be reporting its own
  call of our tool, and waiting for it would wait forever. A step that is recognised as such a report (server `cloud`
  and the name of one of our tools in its title or input) is not shown at all.

**Position.** Each message has where it ends as its `responseId`, `<epoch>/<seq>/<turn>`. `epoch` names one start of the
bridge. Pi leaves failed and interrupted attempts out of what it gives a provider, so a repeated request sees what the
first saw, posts the same ids, and gets the same stretch from its start. A turn's id is made from its message's time and
text.

**When a turn is cut off.** After a restart of the bridge or its machine, or when a step was stopped by itself (the
watchdog does that), `agy` is told so and asked to go on, once in a request. A result of ours that came after its turn
had ended is told with the next prompt. That is the normal way for one that took more than 30 minutes, as the machine
sleeps by then.

**Errors.** A lost connection to the bridge is an `error` whose text makes Pi ask again, which only replays. An error
`agy` ended its turn with is an `error` too when it passes ("How a turn fails" above), and then the next request asks
`agy` to go on; any other is given as `aborted`, which Pi does not ask again after.

**Stopping.** A stop of the agent cancels `agy`'s turn at once (`stopWith`). The agent also cancels a turn that is still
open when its run is over for any other reason, from its regular reconcile.

**Tools `agy` gets.** All of the agent's, except `read`, `write`, `edit`, `bash` and `view_image`. `agy` reads the list
once, so connector tools stay behind `tool_search`, whose answer to `agy` has their schemas added, and are called through
one extra tool, `call_tool`. Pi sees a call of the real tool either way, so the approval rules hold.

**Instructions.** The agent's whole system prompt goes in the system-prompt append, with a paragraph in front that says
which of `agy`'s tools stand for the ones it names. `agy` takes it when a session is made or taken up again, so a change
in between reaches it only then.

**Machine.** `START_BRIDGE` installs the CLI if it is missing, has the sandbox fetch the sign-in itself, writes the
bridge and starts it with a random token. The token is in the agent's storage and in the bridge's environment, which
`agy` inherits. It also starts the proxy on 7421 again whenever that is gone, since the desktop ends it when routing is
switched off; it has the command line the desktop's launcher looks for, so the two share one. No change to the image
was needed. A bridge is replaced between turns when its code is older than the Worker's, and after `agy` said that
nobody is signed in.

**No prompts of ours to `agy`.** A compaction of Pi's transcript uses the shortened transcript itself as the summary. The
provider refuses a request without tools, as judges and observers make. The judge of finished runs only asks a model of
the agent's own provider, and Antigravity has none that may be asked, so such a run gets the verdict for "no model could
judge". The watchdog asks GPT-6 Luna and does nothing without a ChatGPT sign-in.

**Models.** `antigravity/default` leaves the choice to the CLI. The others come from what `agy models` printed at the
sign-in, until a session's `options` replace them for all of the owner's agents.

**Usage.** Each assistant message carries what the model requests of its stretch used (`input`, `output`, `cacheRead`,
`cacheWrite`), with `totalTokens` set to `used`, and lists each request in its diagnostic `requests`: one answer of
agy's with several tool calls gives a message for each call it runs in turn, of which only the first made a request,
so the others have none (zero usage), and a stretch whose steps are hidden can hold several. `miss-counter.ts` compares
request with request, and takes a request after the session was opened anew as the miss cause `restarted` (or
`instructions`, `tools`). A request that read more than the context window is noted as impossible, and so is any count of usage that did, from a bridge too old to tell requests apart. The reported `size`
updates the model's `contextWindow` in `antigravityPlan`.

The agent keeps, as `sandbox_events`, each `session` event with the request after it (`agy_session`: what that
request read anew and cost), each turn's `checked` (`agy_usage`) and impossible counts (`agy_impossible`); those that
disagree are also logged as errors of the Worker.

Messages of agy's turns from 28 December 2026 to the release of 2 January 2027, and of a bridge started before it until it was replaced (one agent's, whose turn stayed open and was steered until 06:20 UTC), are left as they were recorded: those
of steered turns are too high (8%, some over the 1,048,576-token window), and those that are zero are mostly the
further calls of one answer, which were right. Their true counts are in agy's databases, which only the agents'
machines and their memory in R2 hold, and the transcripts are a record of what was said, so they are not rewritten.
Cache misses of Antigravity count from 3 January 2027 (`ANTIGRAVITY_COUNTED_FROM`).

Known gaps: rewinding the conversation in Pi does not rewind `agy`'s memory of it. `agy`'s shell commands inherit
`HTTPS_PROXY`, so their traffic takes the proxy too, which connects them directly unless routing is on. Inline audio
blocks are omitted (text note).

Tests: `test/antigravity-provider.test.ts` runs a real Pi harness on the real bridge and the stand-in;
`test/antigravity-machine.test.ts` has the parts without a process.

## The session on another machine

`agy` keeps a session under `/root/.gemini`, outside the workspace and so outside its backup. Until 29 December 2026 a
sandbox that started from the image, as it does after a release with a new one, had lost it: the CLI was told the
conversation anew, as text of at most 185,000 bytes.

The bridge now keeps a copy after every turn, after a compaction and every five minutes in a turn. It sends it to
`https://environment.cloud-agents.internal/antigravity/memory`, which `Egress` stores in R2 beside the workspace's backup
(`memoryKey`), for that agent's own machines alone. `START_BRIDGE` fetches it on a machine that has no `state.json`. It
goes when the agent's backups do.

- The copy has `conversations/<id>.db`, taken with SQLite's own backup as `agy` keeps it in WAL mode, and `brain/<id>/`
  (images it was given, long tool output) without its logs. That is all `session/resume` needs in 1.6.5: the prompt cache
  still hits, as long as home and working directory stay the same. A conversation of an hour was 73 KB.
- It can be older than the conversation. `known` in `GET /health` says up to which event of which start of the bridge the
  session remembers; `forgotten` (`conversation.ts`) finds what was said since, which goes in front of the next message.
- A session whose copy ends in a turn reports the step that ran as cancelled.
- Without a copy, or when `agy` can't open it, the conversation is told anew as before.

## What real turns showed

`agy` 1.6.4, signed in, driven through the bridge on 26 December 2026:

- The sign-in is one small file, `~/.gemini/antigravity-cli/antigravity-oauth-token-unified`, and works in another sandbox.
- Once the desktop runs, and with it a D-Bus session bus, `agy` ignores that file for a keyring and says nobody is signed
  in, at its next start or token refresh (28 December 2026). `SSH_CONNECTION` in its environment keeps it to the file.
- Model traffic takes `HTTPS_PROXY` as the sign-in does. It needs `daily-cloudcode-pa`, `aicode`, `oauth2`, `www` and
  `play` at `googleapis.com`, and `lh3.googleusercontent.com`.
- The system-prompt append takes effect, our tools can be called directly, and images in a prompt are seen.
- A call of one of our tools also comes as a `tool` event, titled `Run mcp_cloud_<name>`; `isOwnAccount` knows it.
- `agy` gives a call of one of our tools up after 3 minutes, also when it hears of progress (1.6.5, 29 December 2026).
- It keeps the first 192,000 bytes of a prompt and drops the rest (1.6.5, 29 December 2026).
- Its own tools name a file `Path` and a command `CommandLine`. A web search shows as `antigravity` with its title.
- A session is taken up again after `agy` and the bridge were started anew, and remembers what it did.
- A steered turn has one `end`, after an answer to both prompts. A cancel ends the running command and the turn at once.

`agy` 1.6.7, driven by a script of raw ACP on 2 January 2027:

- One `usage_update` for each model request; its count and agy's database agreed on all of 30 requests. Three tool
  calls in one answer are three steps after one request.
- A second prompt has the first answered within 15 ms with its total so far, and a total of its own from nothing.
- `session/resume` in the same `agy` with the same settings kept the cache; with another system-prompt append it
  took the new one and read everything anew; with another MCP address it listed the tools again, also anew.
- A new `agy` process resuming the session read everything anew in 2 of 3 tries, with the same settings.
- `/compact` is one request (a step of type 23, with a try of the same response id beside it), and the request after
  it reads everything anew.
- `agy models` lists a model once for each effort; a session has one entry for a model, and effort apart.
- A prompt refused for the plan's limit is answered in 0.4 s with `end_turn` and no usage. The session keeps the prompt:
  asked after the limit, or by a Claude model meanwhile, it knows it. Claude models have a limit of their own.
