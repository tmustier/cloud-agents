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
  memory.exec("PRAGMA journal_mode = wal; CREATE TABLE IF NOT EXISTS heard (text TEXT)");
  return memory;
}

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
  for (const id of run.prompts) {
    if (run.error === undefined) {
      send({
        id,
        result: {
          stopReason: run.cancelled ? "cancelled" : run.stop,
          ...(run.resultUsage !== undefined && { usage: run.resultUsage }),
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
  const steps = existsSync(join(DIR, "location-blocked"))
    ? [{ text: "\n⚠ This feature is not available in your location.\n" }]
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
  if (ANSWERS_STEER_AT_ONCE) {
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
    CONFIG[params.configId].current = params.value;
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
