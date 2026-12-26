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

Run: `node bridge.mjs`. Environment: `BRIDGE_TOKEN` (required), `BRIDGE_PORT` (default 7431), `BRIDGE_DIR` (state
and logs), `BRIDGE_CWD` (the workspace), `AGY_BIN` (default `agy`), `AGY_ARGS` (extra arguments after `acp`, for
tests). It listens on that port; every request needs `Authorization: Bearer $BRIDGE_TOKEN`, because pages in the
sandbox's Chrome can reach localhost.

- `GET /health` → `{ agy: "1.6.4" | null, session: string | null, turn: string | null }`.
- `POST /turns` `{ id, prompt, history?, model?, effort?, instructions?, tools }` → `{ turn, from }`.
  `id` makes it safe to repeat: a known id changes nothing and answers the same. `prompt` is ACP content blocks.
  `tools` are ours, `[{ name, description, inputSchema }]`, served to `agy` by MCP from then on. `instructions` is
  appended to `agy`'s system prompt when a session is made. `history` is the conversation so far as text; it is used
  only when the session has to be made anew although the conversation is not new (a replaced sandbox, or an agent
  that used another model before). While another turn runs, the prompt steers it (ACP does this) and joins that turn.
- `GET /events?after=<seq>&wait=<ms>` → `{ events }`, waiting up to `wait` for the first one. Each event has `seq`
  (from 1, never reused) and `turn`:
  - `text` `{ text }` and `thought` `{ text }`: pieces as they come.
  - `tool` `{ id, title, kind, input, status, output? }`: a tool `agy` runs itself; again whenever it changes, with
    `status` `running`, `done` or `failed`.
  - `call` `{ id, name, arguments }`: `agy` called one of ours and waits for `POST /results`.
  - `end` `{ stop, error?, usage? }`: `stop` is `end`, `cancelled`, `refused`, `length` or `error`.
- `POST /results` `{ id, text, isError? }` → answers that `call`. Repeating it changes nothing.
- `POST /cancel` → cancels the running turn; it ends with `stop: "cancelled"`.

The events are appended to a file in `BRIDGE_DIR`, so a bridge that is started again still has them, and ends a turn
that was running with `stop: "error"`. It loads the ACP session again when `agy` still has it.

Toward `agy`: ACP version 1 over stdio, no client file system or terminal (it uses its own tools), permission
requests answered with the allowing option, `--dangerously-skip-permissions` (the documented flag for a sandbox),
the model and thinking level by the session's config options, our tools as an HTTP MCP server on the same port
(`/mcp`, with the token).

## Not known until a real signed-in turn

- Which files `agy` keeps its sign-in in without a keyring, and whether they work in another sandbox.
- The exact ACP updates `agy` sends for its tools, and how it names MCP tools.
- Whether its model traffic uses the proxy like its sign-in does, and all hosts it needs.
