# Antigravity as a cloud agent

Working notes for the `antigravity` branch. Delete or fold into the code's own comments and the README once it ships.

## Why it is built this way

Thomas wants to use his Google Antigravity subscription with cloud agents: `agy` as the agent he talks to, behaving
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
   to Antigravity's hosts carried as bytes, so Google sees the CLI's own TLS and no `CF-Worker` header.
2. **Bridge** (`src/antigravity/bridge.mjs`). One Node file without dependencies, written into the sandbox and run
   there. It starts `agy acp`, speaks ACP to it, serves our tools to it as an MCP server, and gives the agent's
   Durable Object a small HTTP interface. Contract below.
3. **Shadow loop** (Worker). A model provider `antigravity` whose "model call" is the next stretch of `agy`'s turn.
   Each tool `agy` runs itself appears as a Pi tool call whose result is what `agy` got. Each of *our* tools that
   `agy` calls over MCP appears as that tool's normal call: Pi runs it as for any model and the result goes back to
   `agy`. The position in the bridge's event log travels in the tool call ids, so a repeated model call replays.
4. **Sign-in** (Worker and page). Settings → Models, with the existing `Logins` flow: a link to open, then the code.
   `agy login --no-browser` runs in a container through the tunnel. Its token files go from that sandbox to `Control`
   and from `Control` into sandboxes by the internal host `Egress` answers, as `--env` secrets do; never through an
   `Agent` or a transcript. `agy` gives up on a code after 5 minutes.

## Bridge contract

Run: `node bridge.mjs`. Environment: `BRIDGE_TOKEN` (required), `BRIDGE_PORT` (default 7431), `BRIDGE_HOST` (default
`0.0.0.0`, since the Worker reaches the port from outside the container, as it does the desktop's), `BRIDGE_DIR`
(state and logs, default `~/.antigravity-bridge`), `BRIDGE_CWD` (the workspace, default where it was started),
`AGY_BIN` (default `agy`), `AGY_ARGS` (extra arguments after the bridge's own, split at spaces, for tests). Every
request needs `Authorization: Bearer $BRIDGE_TOKEN`, because pages in the sandbox's Chrome can reach localhost;
without it the answer is 401. A request that is malformed gets 400 with `{ error }`. The bridge passes its whole
environment on to `agy`, `HTTPS_PROXY` included.

- `GET /health` → `{ agy: "1.6.4" | null, session: string | null, turn: string | null, options }`. `agy` is null
  until `agy acp` has answered `initialize`, which the bridge asks at once when it starts. `options` is null until
  a session exists, then what `agy` offers: `[{ id, current, values: [{ value, name }] }]` with the ids `model`,
  `thought_level` and `mode`. That is the only place the models of the account can be read from.
- `POST /turns` `{ id, prompt, history?, model?, effort?, instructions?, tools }` → `{ turn, from }`. The turn's
  events are those after `from`.
  `id` makes it safe to repeat: a known id changes nothing and answers the same, also after the turn has ended and
  after a restart. `prompt` is ACP content blocks. `tools` are ours, `[{ name, description, inputSchema }]`, served
  to `agy` by MCP from then on. `instructions` is appended to `agy`'s system prompt when a session is made or taken
  up again. `history` is the conversation so far as text; it is used only when the session has to be made anew (a
  replaced sandbox, an agent that used another model before, a session `agy` no longer has), and then goes in front
  of the prompt as a text block. So leave it out or empty for the first message of a conversation. `model` and
  `effort` are matched against the values or names in `options`, whatever the case; a model `agy` does not offer
  ends the turn with an error that lists those it offers, an effort it does not offer is left as it is. While
  another turn runs, the prompt steers it (ACP does this) and joins that turn: `turn` is the running one's.
- `GET /events?after=<seq>&wait=<ms>` → `{ events }`, waiting up to `wait` for the first one. Each event has `seq`
  (from 1, never reused), `turn` and `type`:
  - `text` `{ text }` and `thought` `{ text }`: pieces as they come.
  - `tool` `{ id, title, kind, input, status, output? }`: a tool `agy` runs itself; again whenever it changes, with
    `status` `running`, `done` or `failed`. `output` is text: what `agy` shows for the call, an edit as removed and
    added lines, or else its raw output. A tool still `running` when the turn ends gets a last event with `failed`
    before the `end`, so every tool is closed.
  - `call` `{ id, name, arguments }`: `agy` called one of ours and waits for `POST /results`. If the turn ends
    first, `agy` is told so as the tool's error.
  - `end` `{ stop, error?, code?, usage? }`: `stop` is `end`, `cancelled`, `refused`, `length` or `error`. `error`
    is the message and `code` the ACP error code when `agy` answered an error: nobody signed in is
    `{ stop: "error", error: "Authentication required", code: -32000 }`. `usage` has those of `inputTokens`,
    `outputTokens`, `totalTokens`, `thoughtTokens`, `cachedReadTokens` and `cachedWriteTokens` that `agy` gave.
- `POST /results` `{ id, text, isError? }` → `{}`; answers that `call`. Repeating it changes nothing, nor does one
  for a call whose turn has ended. An id no `call` event had is 404.
- `POST /cancel` → `{}`; cancels the running turn; it ends with `stop: "cancelled"`. Without one it does nothing.

In `BRIDGE_DIR`: `events.jsonl` (the events, one per line), `state.json` (the session, the turn ids, the tools),
`bridge.log`, `agy-acp.log` (`--log-file`) and `agy-stderr.log`. A bridge that is started again still has the
events, and ends a turn that was running with `stop: "error"`. It takes the ACP session up again when `agy` still
has it. When `agy` itself dies in a turn, the turn ends with `stop: "error"` and the next one starts `agy` again.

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

Usage: `agy` advertises `turnUsage`, and its types put it in `_meta.antigravity.turnUsage` of a `usage_update`,
with ACP's usage fields. The bridge adds up those it gets in a turn, and prefers `usage` in the answer to
`session/prompt` if there is one. Whether `agy` reports a turn once, in parts or as a running total is not known,
so the sum may count twice.

Steering: each `POST /turns` in a running turn is one more `session/prompt`. The turn ends when `agy` has answered
all of them, with the stop of the last answer. Google says only that the second prompt "steers that turn instead
of starting a new one", not when it answers each; the tests cover both orders.

Tests: `test/antigravity-bridge.test.ts` runs the bridge against `test/antigravity/agy-stand-in.mjs`, which speaks
enough ACP to play a scripted turn.

## Not known until a real signed-in turn

- Which files `agy` keeps its sign-in in without a keyring, and whether they work in another sandbox.
- The exact ACP updates `agy` sends for its tools, and how it names MCP tools.
- Whether a call of one of our tools also comes as a `tool` event (`agy` reporting its own MCP call) beside the
  `call`. If it does, the shadow loop has to drop one of the two.
- How long `agy` waits for an MCP tool before giving up: some of ours park for a long time.
- Whether the system-prompt append and the eager tools take effect as read from the binary, and how usage adds up.
- When `agy` answers the two prompts of a steered turn.
- Whether its model traffic uses the proxy like its sign-in does, and all hosts it needs.
