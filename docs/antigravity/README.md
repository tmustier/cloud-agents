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

- `GET /health` → `{ agy: "1.6.4" | null, session: string | null, turn: string | null, options, known? }`. `agy` is null
  until `agy acp` has answered `initialize`, which the bridge asks at once when it starts. `options` is null until
  a session exists, then what `agy` offers: `[{ id, current, values: [{ value, name }] }]` with the ids `model`,
  `thought_level` and `mode`. That is the only place the models of the account can be read from.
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
  - `usage` `{ used?, size?, usage? }`: emitted on each `usage_update` (and for any final-step remainder from
    `session/prompt` right before `end`). `used` is current context occupancy, `size` is the model's context window,
    and `usage` is the per-step delta of ACP usage fields.
  - `end` `{ stop, error?, code?, interrupted?, usage?, used?, size? }`: `stop` is `end`, `cancelled`, `refused`, `length` or `error`. `error`
    is the message and `code` the ACP error code when `agy` answered an error: nobody signed in is
    `{ stop: "error", error: "Authentication required", code: -32000 }`. `usage` has the turn totals of `inputTokens`,
    `outputTokens`, `totalTokens`, `thoughtTokens`, `cachedReadTokens` and `cachedWriteTokens` that `agy` gave.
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

If `agy` ends a zero-output turn whose only text is `⚠ This feature is not available in your location.`,
the bridge suppresses the banner text, resets the ACP session, and ends the turn as an `unheard` error so
the run fails instead of looking Done and a retry sends the original prompt anew.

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

Usage: `agy` emits `usage_update` with `used` (current context occupancy), `size` (context window, e.g. `1048576`),
and cumulative `_meta.antigravity.turnUsage`, plus final `usage` in the answer to `session/prompt`. The bridge
computes per-step deltas from `turnUsage` (and any remainder from `session/prompt`), emitting `usage` events so each
Pi assistant message carries its own step's token counts, `totalTokens = used` (exact context size), and cache share.

Dynamic refresh: when `instructions` or `tools` change between turns (for example, a secret or connector was added, or
a release updated tools), the bridge restarts `agy` and calls `session/resume` with the updated `systemPrompt.append`
and MCP tool list, keeping conversation history intact.

Steering: each `POST /turns` in a running turn is one more `session/prompt`. The turn ends when `agy` has answered
all of them, with the stop of the last answer. Google says only that the second prompt "steers that turn instead
of starting a new one", not when it answers each; the tests cover both orders.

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

**Errors.** A lost connection is an `error` whose text makes Pi ask again, which only replays. An error `agy` ended its
turn with is given as `aborted`, which Pi does not ask again after: it would read the same end of the same turn.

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

**Usage.** Each assistant message carries its stretch's token delta (`input`, `output`, `cacheRead`, `cacheWrite`, at no
cost) with `totalTokens` set to `agy`'s reported `used` context occupancy, so `pi.usage`, the UI context/cache meters,
`sessions_sql`, and `feedback` all work identically to Pi durable models without triggering premature compaction.
The reported `size` updates the model's `contextWindow` in `antigravityPlan`.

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
- `agy models` lists a model once for each effort; a session has one entry for a model, and effort apart.

## Not known yet

- What a turn does that runs into the plan's limit.
