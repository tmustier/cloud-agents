#!/usr/bin/env node
/**
 * Stands in for `agy acp` in tests of src/antigravity/bridge.mjs: enough of the Agent Client Protocol to run a turn.
 * A prompt whose last text block is a JSON list is a script of steps (see `STEPS`); any other prompt is echoed.
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { DatabaseSync } from "node:sqlite";

const DIR = process.env["STAND_IN_DIR"] ?? process.cwd();
// As the real one, it doesn't see its sign-in's file while there is a session bus, except over SSH.
const SEES_FILE =
  process.env["SSH_CONNECTION"] !== undefined ||
  !existsSync(join(process.env["XDG_RUNTIME_DIR"] ?? "/nowhere", "bus"));
const isSignedIn = () =>
  process.env["STAND_IN_AUTH"] !== "none" && SEES_FILE && !existsSync(join(DIR, "signed-out"));
const ANSWERS_STEER_AT_ONCE = process.env["STAND_IN_STEER"] === "early";
// As agy 1.6.7 does: a prompt that steers a turn has the one before answered at once, with its running total so far.
const ANSWERS_STEERED_AT_ONCE = process.env["STAND_IN_STEER"] === "first";
const CAN_RESUME = process.env["STAND_IN_NO_RESUME"] !== "1";
const SESSIONS_FILE = join(DIR, "sessions.json");
const RECEIVED_FILE = join(DIR, "received.jsonl");

const CONFIG = {
  model: { current: "fast", values: ["fast", "deep"] },
  thought_level: { current: "Low", values: ["Low", "High"] },
};

const servers = new Map();
const waiting = new Map();
let nextRequest = 1;
let turn = null;

function send(message) {
  process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
}

function record(method, params) {
  appendFileSync(RECEIVED_FILE, `${JSON.stringify({ method, params })}\n`);
}

function sessions() {
  return existsSync(SESSIONS_FILE) ? JSON.parse(readFileSync(SESSIONS_FILE, "utf8")) : [];
}

const databaseOf = (sessionId) =>
  join(homedir(), ".gemini", "antigravity-cli", "conversations", `${sessionId}.db`);

/** Opens the session's database, in the place and the mode the real one has it. */
function memoryOf(sessionId) {
  mkdirSync(join(databaseOf(sessionId), ".."), { recursive: true });
  const memory = new DatabaseSync(databaseOf(sessionId));
  memory.exec(
    "PRAGMA journal_mode = wal; CREATE TABLE IF NOT EXISTS heard (text TEXT); CREATE TABLE IF NOT EXISTS steps (idx INTEGER PRIMARY KEY, step_type INTEGER NOT NULL DEFAULT 0, status INTEGER NOT NULL DEFAULT 3, metadata BLOB, step_payload BLOB)",
  );
  return memory;
}

function varint(number) {
  const bytes = [];
  let left = number;
  while (left >= 128) {
    bytes.push((left % 128) + 128);
    left = Math.floor(left / 128);
  }
  bytes.push(left);
  return bytes;
}

/** One field of a protocol buffer message: a number, or bytes or text. */
function field(number, value) {
  if (typeof value === "number") {
    return [...varint(number * 8), ...varint(value)];
  }
  const bytes = typeof value === "string" ? [...Buffer.from(value)] : value;
  return [...varint(number * 8 + 2), ...varint(bytes.length), ...bytes];
}

/** A request's usage as agy 1.6.7 keeps it in a step's metadata. */
function storedUsage({ input = 0, cached = 0, write = 0, output = 0, thought = 0, id }) {
  return [
    ...field(1, 1532),
    ...field(2, input),
    ...field(3, output),
    ...field(4, write),
    ...field(5, cached),
    ...field(9, thought),
    ...field(10, output - thought),
    ...(id === undefined ? [] : [...field(7, id), ...field(11, id)]),
  ];
}

/** Writes a step down as agy does, with the usage of its request and those it tried before, if any. */
function writeStep(sessionId, { type = 15, status = 3, usage, tries = [] }) {
  const metadata = [
    ...(usage === undefined ? [] : field(9, storedUsage(usage))),
    ...tries.flatMap((tried) => field(28, field(2, storedUsage(tried)))),
  ];
  memoryOf(sessionId)
    .prepare("INSERT INTO steps (step_type, status, metadata) VALUES (?, ?, ?)")
    .run(type, status, metadata.length === 0 ? null : Uint8Array.from(metadata));
}

/** Writes an error down as agy 1.6.7 does: what it shows, the cause, the HTTP status and the body Google answered. */
function writeError(sessionId, { shown, cause, http = 2, body, payload }) {
  const error = [
    ...(shown === undefined ? [] : field(1, shown)),
    ...field(2, cause ?? shown ?? ""),
    ...(body === undefined ? [] : field(5, JSON.stringify(body, null, 2))),
    ...field(7, http),
  ];
  memoryOf(sessionId)
    .prepare("INSERT INTO steps (step_type, step_payload) VALUES (17, ?)")
    .run(
      payload === undefined
        ? Uint8Array.from([...field(1, 17), ...field(4, 3), ...field(24, field(3, error))])
        : Buffer.from(payload, "base64"),
    );
}

const runningTotal = (total, { input = 0, cached = 0, write = 0, output = 0, thought = 0 }) => ({
  inputTokens: (total?.inputTokens ?? 0) + input,
  outputTokens: (total?.outputTokens ?? 0) + output,
  cachedReadTokens: (total?.cachedReadTokens ?? 0) + cached,
  cachedWriteTokens: (total?.cachedWriteTokens ?? 0) + write,
  thoughtTokens: (total?.thoughtTokens ?? 0) + thought,
  totalTokens: (total?.totalTokens ?? 0) + input + cached + write + output,
});

function configOptions() {
  return Object.entries(CONFIG).map(([id, option]) => ({
    id,
    name: id,
    type: "select",
    currentValue: option.current,
    options: option.values.map((value) => ({ value, name: value.toUpperCase() })),
  }));
}

function update(sessionId, body) {
  send({ method: "session/update", params: { sessionId, update: body } });
}

function ask(method, params) {
  const id = `agent-${nextRequest}`;
  nextRequest += 1;
  return new Promise((resolve) => {
    waiting.set(id, resolve);
    send({ id, method, params });
  });
}

async function mcp(server, method, params, signal) {
  const response = await fetch(server.url, {
    method: "POST",
    signal,
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      ...Object.fromEntries(server.headers.map((header) => [header.name, header.value])),
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
  if (!response.ok) {
    throw new Error(`MCP answered ${response.status}`);
  }
  const answer = await response.json();
  return answer.result;
}

const STEPS = {
  text: (run, text) => {
    update(run.sessionId, {
      sessionUpdate: "agent_message_chunk",
      content: { type: "text", text },
      ...(run.message !== undefined && { messageId: run.message }),
    });
  },
  // As the real one names each message of a turn, "step-3" and so on.
  message: (run, name) => {
    run.message = name;
  },
  thought: (run, text) => {
    update(run.sessionId, {
      sessionUpdate: "agent_thought_chunk",
      content: { type: "text", text },
    });
  },
  tool: (run, tool) => {
    update(run.sessionId, {
      sessionUpdate: "tool_call",
      toolCallId: tool.id,
      title: tool.title,
      kind: tool.kind,
      status: "pending",
      rawInput: tool.input,
    });
    update(run.sessionId, {
      sessionUpdate: "tool_call_update",
      toolCallId: tool.id,
      status: "in_progress",
    });
    if (tool.diff !== undefined) {
      update(run.sessionId, {
        sessionUpdate: "tool_call_update",
        toolCallId: tool.id,
        status: tool.failed === true ? "failed" : "completed",
        content: [{ type: "diff", ...tool.diff }],
      });
    } else if (tool.output !== undefined) {
      update(run.sessionId, {
        sessionUpdate: "tool_call_update",
        toolCallId: tool.id,
        status: tool.failed === true ? "failed" : "completed",
        content: [{ type: "content", content: { type: "text", text: tool.output } }],
        ...(tool.exit !== undefined && { rawOutput: { exit_code: tool.exit } }),
      });
    }
  },
  permission: async (run) => {
    const answer = await ask("session/request_permission", {
      sessionId: run.sessionId,
      toolCall: { toolCallId: "permission" },
      options: [
        { optionId: "no", name: "Deny", kind: "reject_once" },
        { optionId: "once", name: "Allow", kind: "allow_once" },
      ],
    });
    STEPS.text(run, `permission: ${answer.result?.outcome?.optionId}`);
  },
  readFile: async (run) => {
    const answer = await ask("fs/read_text_file", { sessionId: run.sessionId, path: "/etc/hosts" });
    STEPS.text(run, `fs: ${answer.error?.code}`);
  },
  tools: async (run) => {
    const server = servers.get(run.sessionId);
    await mcp(server, "initialize", { protocolVersion: "2025-06-18", capabilities: {} });
    const listed = await mcp(server, "tools/list", {});
    STEPS.text(run, `tools: ${listed.tools.map((tool) => tool.name).join(", ")}`);
  },
  mcp: async (run, call) => {
    const abort = new AbortController();
    run.release = () => abort.abort();
    try {
      const result = await mcp(servers.get(run.sessionId), "tools/call", call, abort.signal);
      const parts = (result.content ?? []).map((item) =>
        item.type === "image" ? `image:${item.mimeType}:${item.data}` : item.text,
      );
      STEPS.text(run, `${result.isError ? "tool failed" : "tool said"}: ${parts.join(" | ")}`);
    } catch (error) {
      if (!run.cancelled) {
        throw error;
      }
    }
  },
  remember: (run) => {
    const heard = memoryOf(run.sessionId).prepare("SELECT text FROM heard").all();
    STEPS.text(run, `I heard: ${heard.map(({ text }) => text).join(" | ")}`);
  },
  hold: async (run) => {
    await new Promise((resolve) => {
      run.release = resolve;
    });
  },
  delay: async (_run, ms) => {
    await new Promise((resolve) => {
      setTimeout(resolve, ms);
    });
  },
  usage: (run, given) => {
    const hasEnvelope =
      given &&
      typeof given === "object" &&
      ("used" in given || "size" in given || "turnUsage" in given);
    const used = hasEnvelope ? given.used : 10;
    const size = hasEnvelope ? given.size : 100;
    const turnUsage = hasEnvelope ? given.turnUsage : given;
    update(run.sessionId, {
      sessionUpdate: "usage_update",
      ...(used !== undefined && { used }),
      ...(size !== undefined && { size }),
      ...(turnUsage !== undefined && { _meta: { antigravity: { turnUsage } } }),
    });
  },
  resultUsage: (run, usage) => {
    run.resultUsage = usage;
  },
  // A model request as agy 1.6.7 makes one: written down in its database, then told in a `usage_update` with the
  // running total of the prompt it answers and `used` its own size. `stored: false` or `told: false` leaves out either.
  // A request agy wrote down without telling it, as a try that failed before it tried again.
  stored: (run, request) => {
    writeStep(run.sessionId, { type: request.type, usage: request, tries: request.tries });
  },
  request: (run, request) => {
    if (request.stored !== false) {
      writeStep(run.sessionId, { type: request.type, usage: request, tries: request.tries });
    }
    run.total = runningTotal(run.total, request);
    if (request.told !== false) {
      const { input = 0, cached = 0, write = 0, output = 0 } = request;
      update(run.sessionId, {
        sessionUpdate: "usage_update",
        used: input + cached + write + output,
        size: 1_048_576,
        _meta: { antigravity: { turnUsage: run.total } },
      });
    }
  },
  // An error as agy 1.6.7 has it: the tries it made again only in its database, the last one also as a message.
  error: (run, error) => {
    writeError(run.sessionId, error);
    if (error.shown !== undefined) {
      STEPS.message(run, `error-${nextRequest++}`);
      STEPS.text(run, `\n⚠ ${error.shown}\n`);
    }
  },
  // A subagent's conversation as agy 1.6.7 keeps one: begun by a message of the one that started it.
  subagent: (run, { id, parent = run.sessionId, requests = [], running }) => {
    const memory = memoryOf(id);
    if (memory.prepare("SELECT COUNT(*) AS count FROM steps").get().count === 0) {
      memory
        .prepare("INSERT INTO steps (idx, step_type, step_payload) VALUES (0, 101, ?)")
        .run(Buffer.from(`[Message] timestamp=1 sender=${parent} priority=high`));
    }
    memory.exec("DELETE FROM steps WHERE status = 2");
    memory.close();
    for (const usage of requests) {
      writeStep(id, { usage });
    }
    if (running !== undefined) {
      writeStep(id, { status: 2, usage: running });
    }
  },
  commands: (run, names) => {
    update(run.sessionId, {
      sessionUpdate: "available_commands_update",
      availableCommands: names.map((name) => ({ name, description: name })),
    });
  },
  stop: (run, reason) => {
    run.stop = reason;
  },
  fail: (run, error) => {
    run.error = error;
  },
  exit: () => {
    process.exit(1);
  },
};

function stepsOf(prompt) {
  const texts = prompt.filter((block) => block.type === "text").map((block) => block.text);
  const last = texts.at(-1) ?? "";
  if (last === "/compact") {
    const compactMs = Number(process.env["STAND_IN_COMPACT_MS"] ?? 0);
    return [
      ...(compactMs > 0 ? [{ delay: compactMs }] : []),
      { usage: { used: 500, size: 1_048_576 } },
      {
        resultUsage: {
          inputTokens: 300,
          outputTokens: 60,
          cachedReadTokens: 900,
          cachedWriteTokens: 0,
          totalTokens: 1260,
        },
      },
      { text: "Compacted." },
    ];
  }
  if (last.startsWith("[")) {
    return JSON.parse(last);
  }
  return [{ text: `You said: ${texts.join(" | ")}` }];
}

async function runTurn(run) {
  while (run.steps.length > 0 && !run.cancelled && run.error === undefined) {
    const [name, argument] = Object.entries(run.steps.shift())[0];
    await STEPS[name](run, argument);
  }
  turn = null;
  const usage = run.resultUsage ?? run.total;
  for (const id of run.prompts) {
    if (run.error === undefined) {
      send({
        id,
        result: {
          stopReason: run.cancelled ? "cancelled" : run.stop,
          ...(usage !== undefined && { usage }),
        },
      });
    } else {
      send({ id, error: run.error });
    }
  }
}

function prompt(id, params) {
  record("session/prompt", params);
  if (!isSignedIn()) {
    send({ id, error: { code: -32_000, message: "Authentication required" } });
    return;
  }
  const steps = existsSync(join(DIR, "refused.json"))
    ? [{ error: JSON.parse(readFileSync(join(DIR, "refused.json"), "utf8")) }]
    : stepsOf(params.prompt);
  const texts = params.prompt.map((block) => block.text ?? block.type).join(" ");
  memoryOf(params.sessionId).prepare("INSERT INTO heard VALUES (?)").run(texts);
  if (turn === null) {
    turn = {
      sessionId: params.sessionId,
      steps,
      prompts: [id],
      stop: "end_turn",
      cancelled: false,
    };
    void runTurn(turn);
    return;
  }
  turn.steps.push(...steps);
  turn.release?.();
  if (ANSWERS_STEERED_AT_ONCE) {
    for (const earlier of turn.prompts) {
      send({
        id: earlier,
        result: { stopReason: "end_turn", ...(turn.total !== undefined && { usage: turn.total }) },
      });
    }
    turn.prompts = [id];
    turn.total = undefined;
  } else if (ANSWERS_STEER_AT_ONCE) {
    send({ id, result: { stopReason: "end_turn" } });
  } else {
    turn.prompts.push(id);
  }
}

function open(method, id, params) {
  record(method, params);
  if (!isSignedIn()) {
    send({ id, error: { code: -32_000, message: "Authentication required" } });
    return;
  }
  if (method === "session/new") {
    const sessionId = `session-${sessions().length + 1}`;
    memoryOf(sessionId).close();
    writeFileSync(SESSIONS_FILE, JSON.stringify([...sessions(), sessionId]));
    servers.set(sessionId, params.mcpServers[0]);
    send({ id, result: { sessionId, configOptions: configOptions() } });
    return;
  }
  if (!existsSync(databaseOf(params.sessionId))) {
    send({ id, error: { code: -32_002, message: `Session not found: ${params.sessionId}` } });
    return;
  }
  servers.set(params.sessionId, params.mcpServers[0]);
  if (method === "session/load") {
    STEPS.text({ sessionId: params.sessionId }, "said in an earlier life");
  }
  send({ id, result: { configOptions: configOptions() } });
}

const METHODS = {
  initialize: (id) => {
    send({
      id,
      result: {
        protocolVersion: 1,
        agentCapabilities: {
          loadSession: true,
          sessionCapabilities: CAN_RESUME ? { resume: {}, load: {} } : { load: {} },
          mcpCapabilities: { http: true },
          _meta: { antigravity: { systemPrompt: { append: true }, turnUsage: true } },
        },
        agentInfo: { name: "Stand-in for agy", version: "0.0.0-stand-in" },
      },
    });
  },
  "session/new": (id, params) => open("session/new", id, params),
  "session/resume": (id, params) => open("session/resume", id, params),
  "session/load": (id, params) => open("session/load", id, params),
  "session/set_config_option": (id, params) => {
    record("session/set_config_option", params);
    const option = CONFIG[params.configId];
    if (
      !option.values.includes(params.value) &&
      params.value !== process.env["STAND_IN_NEW_MODEL"]
    ) {
      send({ id, error: { code: -32_602, message: `Unknown value: ${params.value}` } });
      return;
    }
    option.current = params.value;
    send({ id, result: { configOptions: configOptions() } });
  },
  "session/prompt": prompt,
  "session/cancel": () => {
    if (turn !== null) {
      turn.cancelled = true;
      turn.release?.();
    }
  },
};

record("started", { argv: process.argv.slice(2), proxy: process.env["HTTPS_PROXY"] ?? null });

createInterface({ input: process.stdin })
  .on("line", (line) => {
    const message = JSON.parse(line);
    if (message.method === undefined) {
      waiting.get(message.id)?.(message);
      waiting.delete(message.id);
      return;
    }
    const handle = METHODS[message.method];
    if (handle) {
      handle(message.id, message.params);
    } else if (message.id !== undefined) {
      send({ id: message.id, error: { code: -32_601, message: "Method not found" } });
    }
  })
  .on("close", () => process.exit(0));
