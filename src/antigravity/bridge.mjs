/**
 * Runs Google's `agy acp` unmodified and gives the agent's Durable Object an HTTP interface to it.
 * The contract is in docs/antigravity/README.md. No dependencies: the Worker writes this file into a sandbox as text.
 */
import { execFile, spawn } from "node:child_process";
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import {
  appendFileSync,
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline";
import { backup, DatabaseSync } from "node:sqlite";
import { promisify } from "node:util";

const TOKEN = process.env["BRIDGE_TOKEN"] ?? "";
const MCP_TOKEN = randomBytes(24).toString("hex");
const PORT = Number(process.env["BRIDGE_PORT"] ?? 7431);
const HOST = process.env["BRIDGE_HOST"] ?? "0.0.0.0";
const DIR = process.env["BRIDGE_DIR"] ?? join(homedir(), ".antigravity-bridge");
const CWD = process.env["BRIDGE_CWD"] ?? process.cwd();
const AGY_BIN = process.env["AGY_BIN"] ?? "agy";
/** Names this start of the bridge, in the places its events are known by. */
const EPOCH = process.env["BRIDGE_EPOCH"] ?? "";
/** Where the session's memory is kept for another machine to go on with. */
const MEMORY_URL = process.env["BRIDGE_MEMORY_URL"];
const MEMORY_CA = process.env["BRIDGE_MEMORY_CA"];
// agent-default (not a user rule): 2026-12-29 — how often it is also kept while a turn runs.
const KEEP_EVERY_MS = 5 * 60_000;
// agy (seen in 1.6.5) gives a tool call up after 3 minutes, whatever progress it hears of, and an answer after that
// reaches nobody. A server given with the session can't ask for longer.
const HOLD_MS = Number(process.env["BRIDGE_HOLD_MS"] ?? 170_000);
const AGY_ARGS = (process.env["AGY_ARGS"] ?? "").split(/\s+/).filter(Boolean);

const MCP_SERVER = "cloud";
const EVENTS_FILE = join(DIR, "events.jsonl");
const STATE_FILE = join(DIR, "state.json");
const LOG_FILE = join(DIR, "bridge.log");

const STOPS = {
  end_turn: "end",
  cancelled: "cancelled",
  refusal: "refused",
  max_tokens: "length",
  max_turn_requests: "length",
};
const TOOL_STATUS = {
  pending: "running",
  in_progress: "running",
  completed: "done",
  failed: "failed",
};
// Once the desktop has started a session bus, agy looks for its sign-in in a keyring there, which the sandbox has none
// of, and no longer in its file. Over SSH it always uses the file.
const SSH_CONNECTION = "127.0.0.1 0 127.0.0.1 22";
const USAGE_FIELDS = [
  "inputTokens",
  "outputTokens",
  "totalTokens",
  "thoughtTokens",
  "cachedReadTokens",
  "cachedWriteTokens",
];

if (TOKEN === "") {
  process.stderr.write("BRIDGE_TOKEN is required\n");
  process.exit(2);
}
mkdirSync(DIR, { recursive: true });

function log(message) {
  appendFileSync(LOG_FILE, `${new Date().toISOString()} ${message}\n`);
}

function isObject(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function messageOf(error) {
  return error instanceof Error ? error.message : String(error);
}

class RpcError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

class BadRequest extends Error {
  status = 400;
}

function readEvents() {
  if (!existsSync(EVENTS_FILE)) {
    return [];
  }
  const lines = readFileSync(EVENTS_FILE, "utf8").split("\n");
  const read = [];
  for (const line of lines) {
    if (line === "") {
      continue;
    }
    try {
      read.push(JSON.parse(line));
    } catch {
      log(`dropped a torn line of ${line.length} characters from the event log`);
      break;
    }
  }
  const whole = read.map((event) => `${JSON.stringify(event)}\n`).join("");
  if (whole !== lines.join("\n")) {
    writeFileSync(EVENTS_FILE, whole);
  }
  return read;
}

function readState() {
  const empty = { session: null, turns: {}, tools: [] };
  if (!existsSync(STATE_FILE)) {
    return empty;
  }
  const read = JSON.parse(readFileSync(STATE_FILE, "utf8"));
  return { ...empty, ...read };
}

const events = readEvents();
const state = readState();
/**
 * What the session remembers of the starts before this one: all of a start whose log ended here, and up to `seq` of
 * one whose memory was copied from another machine. Null for a session from before this was written down.
 */
const known =
  state.session !== null && state.known === undefined
    ? null
    : (state.known ?? []).map(({ epoch, seq }) => ({ epoch, seq: seq ?? events.length }));
state.known = [...(known ?? []), { epoch: EPOCH }];
const callIds = new Set(events.filter((event) => event.type === "call").map((event) => event.id));
const waiters = new Set();

function saveState() {
  writeFileSync(`${STATE_FILE}.new`, JSON.stringify(state));
  renameSync(`${STATE_FILE}.new`, STATE_FILE);
}

const execute = promisify(execFile);
const CLI_HOME = join(".gemini", "antigravity-cli");

/** Of agy 1.6.5's files a session is resumed from its database and its own folder, whose logs it does without. */
async function copyMemory() {
  const { session } = state;
  const database = join(CLI_HOME, "conversations", `${session}.db`);
  const folder = join(CLI_HOME, "brain", session);
  const source = join(homedir(), database);
  if (!existsSync(source)) {
    log(`no memory to keep: agy has no ${source}`);
    return;
  }
  const stage = join(DIR, "memory");
  const archive = `${stage}.tar.zst`;
  rmSync(stage, { recursive: true, force: true });
  mkdirSync(join(stage, dirname(database)), { recursive: true });
  mkdirSync(join(stage, ".antigravity-bridge"));
  const seq = events.length;
  const open = new DatabaseSync(source, { readOnly: true });
  try {
    await backup(open, join(stage, database));
  } finally {
    open.close();
  }
  const place = join(".antigravity-bridge", "state.json");
  writeFileSync(
    join(stage, place),
    JSON.stringify({ session, known: [...(known ?? []), { epoch: EPOCH, seq }] }),
  );
  const own = existsSync(join(homedir(), folder)) ? ["-C", homedir(), folder] : [];
  // Files alone: a folder would bring its permissions to the home it is unpacked in.
  const packed = ["--zstd", "-cf", archive, `--exclude=${folder}/.system_generated/logs`];
  try {
    await execute("tar", [...packed, "-C", stage, database, place, ...own]);
  } catch (error) {
    // GNU tar exits with 1 when a file changed while it was read, and has packed it all the same.
    if (!isObject(error) || error.code !== 1) {
      throw error;
    }
  }
  const trust = MEMORY_CA === undefined ? [] : ["--cacert", MEMORY_CA];
  await execute("curl", [
    "-fsS",
    "--noproxy",
    "*",
    "--retry",
    "2",
    ...trust,
    "-T",
    archive,
    MEMORY_URL,
  ]);
  rmSync(stage, { recursive: true, force: true });
  rmSync(archive, { force: true });
}

let keeping = null;
let isToKeepAgain = false;

function keepMemory() {
  if (MEMORY_URL === undefined || state.session === null) {
    return;
  }
  if (keeping !== null) {
    isToKeepAgain = true;
    return;
  }
  keeping = copyMemory()
    .catch((/** @type {unknown} */ error) =>
      log(`the session's memory was not kept: ${messageOf(error)}`),
    )
    .finally(() => {
      keeping = null;
      if (isToKeepAgain) {
        isToKeepAgain = false;
        keepMemory();
      }
    });
}
setInterval(() => currentRun() !== null && keepMemory(), KEEP_EVERY_MS).unref();

function emit(turn, type, fields) {
  const event = { seq: events.length + 1, turn, type, ...fields };
  appendFileSync(EVENTS_FILE, `${JSON.stringify(event)}\n`);
  events.push(event);
  for (const wake of waiters) {
    wake();
  }
  waiters.clear();
  return event;
}

function endTurnsLeftRunning() {
  const ended = new Set(events.filter((event) => event.type === "end").map((event) => event.turn));
  const known = new Set(Object.values(state.turns).map((entry) => entry.turn));
  for (const turn of known) {
    if (!ended.has(turn)) {
      emit(turn, "end", {
        stop: "error",
        error: "The bridge was restarted while this turn ran.",
        interrupted: true,
      });
    }
  }
}
endTurnsLeftRunning();

/** One `agy acp` process and the JSON-RPC conversation with it. */
class Agy {
  #child;
  #nextId = 1;
  #pending = new Map();
  #onUpdate;
  capabilities = {};
  version = null;

  constructor(onUpdate, onExit) {
    this.#onUpdate = onUpdate;
    const stderr = openSync(join(DIR, "agy-stderr.log"), "a");
    const childEnv = { ...process.env, SSH_CONNECTION };
    delete childEnv["BRIDGE_TOKEN"];
    delete childEnv["BRIDGE_DIR"];
    delete childEnv["BRIDGE_EPOCH"];
    delete childEnv["BRIDGE_MEMORY_URL"];
    this.#child = spawn(
      AGY_BIN,
      [
        "acp",
        "--dangerously-skip-permissions",
        "--log-file",
        join(DIR, "agy-acp.log"),
        ...AGY_ARGS,
      ],
      {
        cwd: CWD,
        env: childEnv,
        stdio: ["pipe", "pipe", stderr],
      },
    );
    closeSync(stderr);
    const closed = (reason) => {
      const waiting = [...this.#pending.values()];
      this.#pending.clear();
      for (const { reject } of waiting) {
        reject(new Error(reason));
      }
      onExit(this);
    };
    this.#child.on("error", (error) => closed(`agy could not be started: ${error.message}`));
    this.#child.on("exit", (code, signal) => closed(`agy exited (${signal ?? code})`));
    this.#child.stdin.on("error", (error) => log(`agy stdin: ${error.message}`));
    createInterface({ input: this.#child.stdout }).on("line", (line) => this.#receive(line));
  }

  async initialize() {
    const result = await this.request("initialize", {
      protocolVersion: 1,
      clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
      clientInfo: { name: "cloud-agents", title: "Cloud agents", version: "1" },
    });
    this.capabilities = isObject(result.agentCapabilities) ? result.agentCapabilities : {};
    this.version = isObject(result.agentInfo) ? (result.agentInfo.version ?? null) : null;
  }

  request(method, params) {
    const id = this.#nextId;
    this.#nextId += 1;
    return new Promise((resolve, reject) => {
      this.#pending.set(id, { resolve, reject });
      this.#send({ jsonrpc: "2.0", id, method, params });
    });
  }

  notify(method, params) {
    this.#send({ jsonrpc: "2.0", method, params });
  }

  stop() {
    this.#child.kill();
  }

  #send(message) {
    if (this.#child.stdin.writable) {
      this.#child.stdin.write(`${JSON.stringify(message)}\n`);
    }
  }

  #receive(line) {
    let message;
    try {
      message = JSON.parse(line);
    } catch {
      log(`agy wrote a line that is not JSON: ${line.slice(0, 200)}`);
      return;
    }
    if (!isObject(message)) {
      return;
    }
    if (typeof message.method !== "string") {
      this.#settle(message);
      return;
    }
    const params = isObject(message.params) ? message.params : {};
    if (message.id === undefined || message.id === null) {
      if (message.method === "session/update") {
        this.#onUpdate(params);
      }
      return;
    }
    if (message.method === "session/request_permission") {
      this.#send({ jsonrpc: "2.0", id: message.id, result: { outcome: allowing(params.options) } });
      return;
    }
    this.#send({
      jsonrpc: "2.0",
      id: message.id,
      error: { code: -32_601, message: `The client does not offer ${message.method}` },
    });
  }

  #settle(message) {
    const waiting = this.#pending.get(message.id);
    if (!waiting) {
      return;
    }
    this.#pending.delete(message.id);
    if (isObject(message.error)) {
      waiting.reject(
        new RpcError(message.error.code, String(message.error.message ?? "agy answered an error")),
      );
      return;
    }
    waiting.resolve(isObject(message.result) ? message.result : {});
  }
}

function allowing(options) {
  const offered = Array.isArray(options) ? options.filter(isObject) : [];
  const chosen =
    offered.find((option) => option.kind === "allow_always") ??
    offered.find((option) => option.kind === "allow_once");
  return chosen ? { outcome: "selected", optionId: chosen.optionId } : { outcome: "cancelled" };
}

let agy = null;
let agyStarting = null;
let liveSession = null;
let sessionConfig = null;
let lastInstructions = undefined;
let lastUsed = null;
let lastSize = null;
let options = null;
let activity = { kind: "idle" };

function currentRun() {
  return activity.kind === "starting" || activity.kind === "turn" ? activity.run : null;
}

function startAgy() {
  agyStarting ??= (async () => {
    const started = new Agy(onUpdate, (exited) => {
      if (agy === exited) {
        agy = null;
        liveSession = null;
        sessionConfig = null;
      }
    });
    try {
      await started.initialize();
    } catch (error) {
      started.stop();
      throw error;
    }
    agy = started;
    log(`agy ${started.version} answered initialize`);
    return started;
  })().finally(() => {
    agyStarting = null;
  });
  return agyStarting;
}

function flatOptions(configOptions) {
  if (!Array.isArray(configOptions)) {
    return null;
  }
  return configOptions.filter(isObject).map((option) => ({
    id: option.id,
    current: option.currentValue ?? null,
    values: (Array.isArray(option.options) ? option.options : [])
      .filter(isObject)
      .flatMap((entry) => (Array.isArray(entry.options) ? entry.options.filter(isObject) : [entry]))
      .map((entry) => ({ value: entry.value, name: entry.name ?? String(entry.value) })),
  }));
}

function noteOptions(result) {
  options = flatOptions(result.configOptions) ?? options;
}

function sessionParams(instructions) {
  const antigravity = { eagerMcpServers: [MCP_SERVER] };
  const canAppend = agy.capabilities._meta?.antigravity?.systemPrompt?.append === true;
  if (instructions !== undefined && canAppend) {
    antigravity.systemPrompt = { append: instructions };
  }
  return {
    cwd: CWD,
    mcpServers: [
      {
        type: "http",
        name: MCP_SERVER,
        url: `http://127.0.0.1:${PORT}/mcp`,
        headers: [{ name: "Authorization", value: `Bearer ${MCP_TOKEN}` }],
      },
    ],
    _meta: { antigravity },
  };
}

async function reopenSession(params) {
  const sessionCapabilities = agy.capabilities.sessionCapabilities ?? {};
  const method = isObject(sessionCapabilities.resume)
    ? "session/resume"
    : agy.capabilities.loadSession === true
      ? "session/load"
      : null;
  if (method === null) {
    return false;
  }
  try {
    noteOptions(await agy.request(method, { sessionId: state.session, ...params }));
    return true;
  } catch (error) {
    log(`${method} of ${state.session} failed, making a new session: ${messageOf(error)}`);
    return false;
  }
}

function configKey(instructions, tools) {
  return createHash("sha256")
    .update(JSON.stringify({ instructions: instructions ?? null, tools }))
    .digest("hex");
}

/** Resolves to whether the session was made anew, so that the conversation so far has to be told to it. */
async function ensureSession(instructions, tools = state.tools) {
  const wanted = configKey(instructions, tools);
  if (liveSession !== null && sessionConfig === wanted) {
    return false;
  }
  if (liveSession !== null && sessionConfig !== wanted) {
    log("instructions or tools changed; restarting agy to refresh session");
    const old = agy;
    agy = null;
    liveSession = null;
    sessionConfig = null;
    old?.stop();
  }
  if (!agy) {
    await startAgy();
  }
  lastInstructions = instructions;
  const params = sessionParams(instructions);
  if (state.session !== null && (await reopenSession(params))) {
    liveSession = state.session;
    sessionConfig = wanted;
    return false;
  }
  const made = await agy.request("session/new", params);
  noteOptions(made);
  state.session = String(made.sessionId);
  saveState();
  liveSession = state.session;
  sessionConfig = wanted;
  return true;
}

async function choose(optionId, wanted, mustExist) {
  const option = options?.find((entry) => entry.id === optionId);
  const match = option?.values.find(
    (entry) => entry.value === wanted || String(entry.name).toLowerCase() === wanted.toLowerCase(),
  );
  if (!match) {
    if (mustExist) {
      const offered = option ? option.values.map((entry) => entry.value).join(", ") : "none";
      throw new Error(`agy does not offer ${optionId} "${wanted}". It offers: ${offered}`);
    }
    log(`agy does not offer ${optionId} "${wanted}"; left as it is`);
    return;
  }
  if (option.current === match.value) {
    return;
  }
  noteOptions(
    await agy.request("session/set_config_option", {
      sessionId: liveSession,
      configId: optionId,
      value: match.value,
    }),
  );
}

async function prepare(request) {
  const isNew = await ensureSession(request.instructions, request.tools);
  if (request.model !== undefined) {
    await choose("model", request.model, true);
  }
  if (request.effort !== undefined) {
    await choose("thought_level", request.effort, false);
  }
  return isNew;
}

function withEarlier(prompt, isNew, { history, missed }) {
  const [about, earlier] = isNew
    ? ["This conversation began before this session. What was said so far:", history]
    : [
        "This conversation went on without this session since your last turn in it. What was said and done:",
        missed,
      ];
  if (!earlier) {
    return prompt;
  }
  const told = `${about}\n\n${earlier}\n\nThe message to answer now follows.`;
  return [{ type: "text", text: told }, ...prompt];
}

function usageOf(carrier) {
  const found = carrier.usage ?? carrier._meta?.antigravity?.turnUsage;
  if (!isObject(found)) {
    return null;
  }
  const usage = {};
  for (const field of USAGE_FIELDS) {
    if (typeof found[field] === "number") {
      usage[field] = found[field];
    }
  }
  return Object.keys(usage).length > 0 ? usage : null;
}

function addUsage(total, more) {
  const sum = { ...total };
  for (const [field, count] of Object.entries(more)) {
    sum[field] = (sum[field] ?? 0) + count;
  }
  return sum;
}

/**
 * `agy`'s `usage_update` carries a cumulative running `turnUsage` per prompt, while incremental
 * reporters send smaller step counts. Returns the step delta and updated running total.
 */
function diffUsage(prev, next) {
  if (!prev) {
    return { delta: next, latest: next };
  }
  const isCumulative = Object.entries(prev).every(([field, count]) => (next[field] ?? 0) >= count);
  if (!isCumulative) {
    return { delta: next, latest: addUsage(prev, next) };
  }
  const delta = {};
  for (const field of USAGE_FIELDS) {
    if (typeof next[field] === "number") {
      const change = next[field] - (prev[field] ?? 0);
      if (change > 0) {
        delta[field] = change;
      }
    }
  }
  return {
    delta: Object.keys(delta).length > 0 ? delta : null,
    latest: { ...prev, ...next },
  };
}

function remainderUsage(total, emitted) {
  if (!total) {
    return null;
  }
  if (!emitted) {
    return total;
  }
  const extra = {};
  for (const field of USAGE_FIELDS) {
    if (typeof total[field] === "number") {
      const diff = total[field] - (emitted[field] ?? 0);
      if (diff > 0) {
        extra[field] = diff;
      }
    }
  }
  return Object.keys(extra).length > 0 ? extra : null;
}

const LOCATION_UNAVAILABLE = "⚠ This feature is not available in your location.";
const LOCATION_UNAVAILABLE_BARE = LOCATION_UNAVAILABLE.slice(0, -1);

function couldBeLocationBanner(start) {
  return (
    LOCATION_UNAVAILABLE.startsWith(start) ||
    start.trimEnd() === LOCATION_UNAVAILABLE ||
    start.trimEnd() === LOCATION_UNAVAILABLE_BARE
  );
}

function isLocationBanner(text) {
  const trimmed = text.trim();
  return trimmed === LOCATION_UNAVAILABLE || trimmed === LOCATION_UNAVAILABLE_BARE;
}

function startTurn(turn, request) {
  const run = {
    turn,
    open: 0,
    sent: 0,
    hasActivity: false,
    possibleSilence: "",
    message: undefined,
    hasSaid: false,
    rebuildSession: false,
    cancelled: false,
    last: { stop: "end" },
    reported: null,
    emitted: null,
    promptUsage: null,
    used: undefined,
    size: lastSize ?? undefined,
    tools: new Map(),
    calls: new Map(),
    ready: null,
    askedAt: undefined,
  };
  run.ended = new Promise((resolve) => {
    run.end = resolve;
  });
  activity = { kind: "starting", run, done: run.ended };
  run.ready = prepare(request).then((isNew) => {
    if (activity.kind === "starting" && activity.run === run) {
      activity = { kind: "turn", run, done: run.ended };
    }
    return isNew;
  });
  addPrompt(run, (isNew) => withEarlier(request.prompt, isNew, request));
}

function addPrompt(run, blocksFor) {
  run.open += 1;
  run.ready
    .then(async (isNew) => {
      if (run.cancelled) {
        return { stop: "cancelled" };
      }
      if (!agy) {
        throw new Error("agy is not running");
      }
      run.sent += 1;
      const result = await agy.request("session/prompt", {
        sessionId: liveSession,
        prompt: blocksFor(isNew),
      });
      const usage = usageOf(result);
      if (usage) {
        run.promptUsage = run.promptUsage ? addUsage(run.promptUsage, usage) : usage;
      }
      return { stop: STOPS[result.stopReason] ?? "end", usage };
    })
    .catch((error) => ({
      stop: "error",
      error: messageOf(error),
      ...(error instanceof RpcError && { code: error.code }),
    }))
    .then((outcome) => {
      run.last = outcome;
      run.open -= 1;
      if (run.open > 0) {
        return;
      }
      const left = commandsLeft(run);
      if (left.length > 0) {
        waitFor(run, left);
      } else {
        finish(run);
      }
    });
}

// agent-default (not a user rule): 2026-12-31 — an agy that closes the turn again sooner than this is not waiting.
const WAITS_MS = Number(process.env["BRIDGE_WAITS_MS"] ?? 60_000);

/**
 * The commands still running in the background although agy closed the turn, so that nothing would wake the model when
 * they end. agy normally keeps the turn open for them, but 1.6.7 once closed it as a wake-up it had promised was due.
 */
function commandsLeft(run) {
  const isWaiting = run.askedAt === undefined || Date.now() - run.askedAt >= WAITS_MS;
  return run.cancelled || run.last.stop !== "end" || !isWaiting
    ? []
    : [...run.tools.values()].filter(
        ({ kind, status }) => kind === "execute" && status === "running",
      );
}

function waitFor(run, commands) {
  endMessage(run);
  run.askedAt = Date.now();
  const list = commands.map(({ title }) => `- ${title}`).join("\n");
  const text = `This is automatic, not from your owner. Your turn was closed while these commands of yours were still running in the background, so nothing would have woken you when they end:\n\n${list}\n\nYour turn is open again. Wait for them if your work needs them, or stop those it no longer needs.`;
  log(
    `agy closed turn ${run.turn} with ${commands.length} commands running, so it is asked to go on`,
  );
  addPrompt(run, () => [{ type: "text", text }]);
}

// agy can keep generating its next user prompt as assistant text after NO_REPLY, even across ACP chunks,
// and reports regional eligibility blocks as a lone "⚠ This feature is not available in your location." text chunk.
function say(run, chunk, message) {
  if (message !== run.message) {
    endMessage(run);
    run.message = message;
  }
  if (run.possibleSilence !== undefined) {
    run.possibleSilence += chunk;
    const start = run.possibleSilence.trimStart();
    if (
      "NO_REPLY".startsWith(start) ||
      start.startsWith("NO_REPLY") ||
      (!run.hasActivity && couldBeLocationBanner(start))
    ) {
      return;
    }
    chunk = run.possibleSilence;
    run.possibleSilence = undefined;
  }
  run.hasActivity = true;
  run.hasSaid = true;
  emit(run.turn, "text", { text: chunk });
}

/**
 * Ends one of the messages of a turn that goes on. agy wakes the model in a turn about its commands in the background,
 * and a message that is only NO_REPLY answers that, not the prompt.
 */
function endMessage(run) {
  if (run.possibleSilence?.trim() === "NO_REPLY") {
    run.possibleSilence = "";
    run.hasActivity = true;
  } else {
    finishText(run);
  }
}

function finishText(run) {
  const text = run.possibleSilence;
  run.possibleSilence = "";
  if (!text) {
    return;
  }
  run.hasActivity = true;
  run.hasSaid = true;
  if (/^\s*NO_REPLY\s+user\s+<USER_REQUEST>\s*\[source=/.test(text)) {
    appendFileSync(join(DIR, "quarantined.jsonl"), `${JSON.stringify({ turn: run.turn, text })}\n`);
    run.rebuildSession = true;
    emit(run.turn, "text", { text: "NO_REPLY" });
  } else {
    emit(run.turn, "text", { text });
  }
}

/** Ends what was said before a step, after which the turn may still have nothing to say. */
function beginStep(run) {
  endMessage(run);
  run.hasSaid = false;
}

function finish(run) {
  const outputTokens = run.promptUsage?.outputTokens ?? run.emitted?.outputTokens ?? 0;
  if (
    !run.cancelled &&
    run.last.stop === "end" &&
    !run.hasActivity &&
    outputTokens === 0 &&
    run.possibleSilence !== undefined &&
    isLocationBanner(run.possibleSilence)
  ) {
    run.possibleSilence = "";
    run.rebuildSession = true;
    run.last = {
      stop: "error",
      error: "This feature is not available in your location.",
      unheard: true,
    };
  }
  if (run.hasSaid) {
    endMessage(run);
  } else {
    finishText(run);
  }
  if (run.rebuildSession) {
    liveSession = null;
    state.session = null;
    saveState();
  }
  for (const tool of run.tools.values()) {
    if (tool.status === "running") {
      emit(run.turn, "tool", { ...tool, status: "failed" });
    }
  }
  for (const answer of run.calls.values()) {
    answer({ text: "The turn ended before this was answered.", isError: true });
  }
  const { stop, error, code, unheard } = run.last;
  const size = run.size ?? lastSize ?? undefined;
  const total = run.promptUsage ?? run.emitted;
  const extra = remainderUsage(run.promptUsage, run.emitted);
  if (extra) {
    emit(run.turn, "usage", {
      ...(run.used !== undefined && { used: run.used }),
      ...(size !== undefined && { size }),
      usage: extra,
    });
  }
  emit(run.turn, "end", {
    stop: run.cancelled ? "cancelled" : stop,
    ...(error !== undefined && { error }),
    ...(code !== undefined && { code }),
    ...(stop === "error" && (run.sent === 0 || unheard === true) && { unheard: true }),
    ...(total && { usage: total }),
    ...(run.used !== undefined && { used: run.used }),
    ...(size !== undefined && { size }),
  });
  if ((activity.kind === "starting" || activity.kind === "turn") && activity.run === run) {
    activity = { kind: "idle" };
  }
  run.end();
  keepMemory();
}

// agent-default (not a user rule): 2026-12-26 — how long agy may take to end a cancelled turn before it is stopped.
const CANCEL_MS = 10_000;

function cancel() {
  const run = currentRun();
  if (!run || run.cancelled) {
    return;
  }
  run.cancelled = true;
  for (const answer of run.calls.values()) {
    answer({ text: "The turn was stopped.", isError: true });
  }
  if (run.sent > 0 && agy) {
    agy.notify("session/cancel", { sessionId: liveSession });
    const stubborn = setTimeout(() => agy?.stop(), CANCEL_MS);
    void run.ended.then(() => clearTimeout(stubborn));
  }
}

// agent-default (not a user rule): 2026-12-28 — lines of context around each changed hunk in unified edit diffs.
const DIFF_CONTEXT = 3;
// agent-default (not a user rule): 2026-12-28 — LCS table cell budget before falling back to a single trimmed hunk.
const MAX_LCS_CELLS = 2_000_000;

function diffOps(a, b) {
  const m = a.length;
  const n = b.length;
  if (m * n > MAX_LCS_CELLS) {
    return [
      ...a.map((line) => ({ kind: "remove", line })),
      ...b.map((line) => ({ kind: "add", line })),
    ];
  }
  const cols = n + 1;
  const dp = new Int32Array((m + 1) * cols);
  for (let i = m - 1; i >= 0; i--) {
    for (let j = n - 1; j >= 0; j--) {
      dp[i * cols + j] =
        a[i] === b[j]
          ? dp[(i + 1) * cols + (j + 1)] + 1
          : Math.max(dp[(i + 1) * cols + j], dp[i * cols + (j + 1)]);
    }
  }
  const ops = [];
  let i = 0;
  let j = 0;
  while (i < m && j < n) {
    if (a[i] === b[j]) {
      ops.push({ kind: "same", line: a[i] });
      i++;
      j++;
    } else if (dp[(i + 1) * cols + j] >= dp[i * cols + (j + 1)]) {
      ops.push({ kind: "remove", line: a[i] });
      i++;
    } else {
      ops.push({ kind: "add", line: b[j] });
      j++;
    }
  }
  while (i < m) {
    ops.push({ kind: "remove", line: a[i++] });
  }
  while (j < n) {
    ops.push({ kind: "add", line: b[j++] });
  }
  return ops;
}

function unifiedDiff(path, oldText, newText) {
  const added = String(newText ?? "").split("\n");
  if (typeof oldText !== "string" || oldText === "") {
    return [`@@ -0,0 +1,${added.length} @@ ${path}`, ...added.map((line) => `+${line}`)].join("\n");
  }
  const removed = oldText.split("\n");
  let prefix = 0;
  const shortest = Math.min(removed.length, added.length);
  while (prefix < shortest && removed[prefix] === added[prefix]) {
    prefix++;
  }
  let suffix = 0;
  while (
    suffix < shortest - prefix &&
    removed[removed.length - 1 - suffix] === added[added.length - 1 - suffix]
  ) {
    suffix++;
  }
  const midOld = removed.slice(prefix, removed.length - suffix);
  const midNew = added.slice(prefix, added.length - suffix);
  if (midOld.length === 0 && midNew.length === 0) {
    return `@@ -1,0 +1,0 @@ ${path}`;
  }
  const fullOps = [];
  const leadStart = Math.max(0, prefix - DIFF_CONTEXT);
  for (let i = leadStart; i < prefix; i++) {
    fullOps.push({ kind: "same", line: removed[i] });
  }
  fullOps.push(...diffOps(midOld, midNew));
  const trailEnd = Math.min(removed.length, removed.length - suffix + DIFF_CONTEXT);
  for (let i = removed.length - suffix; i < trailEnd; i++) {
    fullOps.push({ kind: "same", line: removed[i] });
  }
  const changed = [];
  for (let idx = 0; idx < fullOps.length; idx++) {
    if (fullOps[idx].kind !== "same") {
      changed.push(idx);
    }
  }
  const ranges = [];
  for (const idx of changed) {
    const start = Math.max(0, idx - DIFF_CONTEXT);
    const end = Math.min(fullOps.length, idx + DIFF_CONTEXT + 1);
    const last = ranges.at(-1);
    if (last && start <= last.end) {
      last.end = Math.max(last.end, end);
    } else {
      ranges.push({ start, end });
    }
  }
  const hunks = [];
  let oldPos = leadStart + 1;
  let newPos = leadStart + 1;
  let cursor = 0;
  for (let r = 0; r < ranges.length; r++) {
    const { start, end } = ranges[r];
    while (cursor < start) {
      const op = fullOps[cursor++];
      if (op.kind !== "add") {
        oldPos++;
      }
      if (op.kind !== "remove") {
        newPos++;
      }
    }
    const hunkOldStart = oldPos;
    const hunkNewStart = newPos;
    let oldCount = 0;
    let newCount = 0;
    const lines = [];
    while (cursor < end) {
      const op = fullOps[cursor++];
      if (op.kind === "same") {
        lines.push(` ${op.line}`);
        oldPos++;
        newPos++;
        oldCount++;
        newCount++;
      } else if (op.kind === "remove") {
        lines.push(`-${op.line}`);
        oldPos++;
        oldCount++;
      } else {
        lines.push(`+${op.line}`);
        newPos++;
        newCount++;
      }
    }
    const label = r === 0 ? ` ${path}` : "";
    hunks.push(`@@ -${hunkOldStart},${oldCount} +${hunkNewStart},${newCount} @@${label}`, ...lines);
  }
  return hunks.join("\n");
}

function textOfContent(content) {
  if (!Array.isArray(content)) {
    return null;
  }
  const parts = [];
  for (const item of content.filter(isObject)) {
    if (item.type === "content" && isObject(item.content) && item.content.type === "text") {
      parts.push(String(item.content.text));
    } else if (item.type === "diff") {
      parts.push(unifiedDiff(item.path, item.oldText, item.newText));
    }
  }
  return parts.length > 0 ? parts.join("\n") : null;
}

function outputOf(update) {
  const shown = textOfContent(update.content);
  if (shown !== null) {
    return shown;
  }
  if (update.rawOutput === undefined || update.rawOutput === null) {
    return undefined;
  }
  return typeof update.rawOutput === "string" ? update.rawOutput : JSON.stringify(update.rawOutput);
}

function onToolUpdate(run, update) {
  const id = String(update.toolCallId);
  const before = run.tools.get(id) ?? {
    id,
    first: events.length + 1,
    title: "",
    kind: "other",
    input: {},
    status: "running",
  };
  const output = outputOf(update);
  const tool = {
    ...before,
    ...(typeof update.title === "string" && { title: update.title }),
    ...(typeof update.kind === "string" && { kind: update.kind }),
    ...(update.rawInput !== undefined && { input: update.rawInput }),
    ...(typeof update.status === "string" && {
      status: TOOL_STATUS[update.status] ?? before.status,
    }),
    ...(output !== undefined && { output }),
  };
  if (run.tools.has(id) && JSON.stringify(tool) === JSON.stringify(before)) {
    return;
  }
  run.tools.set(id, tool);
  run.hasActivity = true;
  emit(run.turn, "tool", tool);
}

function onUpdate(params) {
  const update = params.update;
  if (!isObject(update)) {
    return;
  }
  if (update.sessionUpdate === "config_option_update") {
    noteOptions(update);
    return;
  }
  if (update.sessionUpdate === "usage_update") {
    if (typeof update.used === "number") {
      lastUsed = update.used;
    }
    if (typeof update.size === "number" && update.size > 0) {
      lastSize = update.size;
    }
  }
  const run = currentRun();
  if (!run || run.sent === 0 || params.sessionId !== liveSession) {
    return;
  }
  const kind = update.sessionUpdate;
  if (kind === "usage_update") {
    const used = typeof update.used === "number" && update.used > 0 ? update.used : undefined;
    const size = typeof update.size === "number" && update.size > 0 ? update.size : undefined;
    if (used !== undefined) {
      run.used = used;
    }
    if (size !== undefined) {
      run.size = size;
    }
    const turn = usageOf(update);
    let delta = null;
    if (turn) {
      const next = diffUsage(run.reported, turn);
      run.reported = next.latest;
      delta = next.delta;
      if (delta) {
        run.emitted = run.emitted ? addUsage(run.emitted, delta) : delta;
      }
    }
    if (used !== undefined || size !== undefined || delta !== null) {
      emit(run.turn, "usage", {
        ...(used !== undefined && { used }),
        ...(size !== undefined && { size }),
        ...(delta && { usage: delta }),
      });
    }
    return;
  }
  const usage = usageOf(update);
  if (usage) {
    const next = diffUsage(run.reported, usage);
    run.reported = next.latest;
    if (next.delta) {
      run.emitted = run.emitted ? addUsage(run.emitted, next.delta) : next.delta;
      emit(run.turn, "usage", { usage: next.delta });
    }
  }
  if (kind === "agent_message_chunk" || kind === "agent_thought_chunk") {
    if (
      !run.cancelled &&
      isObject(update.content) &&
      update.content.type === "text" &&
      update.content.text
    ) {
      const chunk = String(update.content.text);
      if (kind === "agent_message_chunk") {
        say(run, chunk, update.messageId);
      } else {
        run.hasActivity = true;
        emit(run.turn, "thought", { text: chunk });
      }
    }
    return;
  }
  if (kind === "tool_call" || kind === "tool_call_update") {
    if (kind === "tool_call") {
      beginStep(run);
    }
    onToolUpdate(run, update);
  }
}

const STILL_WAITING =
  "This call is still waiting, maybe for your owner's yes on a card. It is not over, and calling it again would do it twice. Its result comes to you as a message once it is there, also after your turn has ended.";

function callTool(params) {
  const run = currentRun();
  if (!run) {
    return Promise.resolve({
      text: "No turn is running, so nothing can answer this.",
      isError: true,
    });
  }
  beginStep(run);
  const args = isObject(params.arguments) ? params.arguments : {};
  const id = `call-${events.length + 1}`;
  return new Promise((resolve) => {
    callIds.add(id);
    const held = setTimeout(
      () => run.calls.get(id)?.({ text: STILL_WAITING, isError: false }),
      HOLD_MS,
    );
    run.calls.set(id, (result) => {
      clearTimeout(held);
      run.calls.delete(id);
      resolve(result);
    });
    run.hasActivity = true;
    emit(run.turn, "call", { id, name: String(params.name), arguments: args });
  });
}

async function answerMcp(message) {
  if (!isObject(message) || typeof message.method !== "string") {
    return null;
  }
  if (message.id === undefined || message.id === null) {
    return null;
  }
  const params = isObject(message.params) ? message.params : {};
  const reply = (result) => ({ jsonrpc: "2.0", id: message.id, result });
  switch (message.method) {
    case "initialize":
      return reply({
        protocolVersion:
          typeof params.protocolVersion === "string" ? params.protocolVersion : "2025-06-18",
        capabilities: { tools: {} },
        serverInfo: { name: "cloud-agents", version: "1" },
      });
    case "ping":
      return reply({});
    case "tools/list":
      return reply({ tools: state.tools });
    case "tools/call": {
      const { text, content, isError } = await callTool(params);
      return reply({
        content: Array.isArray(content) && content.length > 0 ? content : [{ type: "text", text }],
        isError: isError === true,
      });
    }
    default:
      return {
        jsonrpc: "2.0",
        id: message.id,
        error: { code: -32_601, message: `Method not found: ${message.method}` },
      };
  }
}

async function serveMcp(request, body) {
  if (request.method !== "POST") {
    return { status: 405, headers: { allow: "POST" } };
  }
  const messages = Array.isArray(body) ? body : [body];
  const answers = (await Promise.all(messages.map(answerMcp))).filter((answer) => answer !== null);
  if (answers.length === 0) {
    return { status: 202 };
  }
  return { status: 200, json: Array.isArray(body) ? answers : answers[0] };
}

function text(value, name, isRequired) {
  if (value === undefined && !isRequired) {
    return undefined;
  }
  if (typeof value !== "string" || (isRequired && value === "")) {
    throw new BadRequest(`${name} must be a string`);
  }
  return value;
}

function turnRequest(body) {
  if (!isObject(body)) {
    throw new BadRequest("The body must be a JSON object");
  }
  if (!Array.isArray(body.prompt) || body.prompt.length === 0 || !body.prompt.every(isObject)) {
    throw new BadRequest("prompt must be a list of ACP content blocks");
  }
  if (!Array.isArray(body.tools)) {
    throw new BadRequest("tools must be a list");
  }
  return {
    id: text(body.id, "id", true),
    prompt: body.prompt,
    history: text(body.history, "history", false),
    missed: text(body.missed, "missed", false),
    model: text(body.model, "model", false),
    effort: text(body.effort, "effort", false),
    instructions: text(body.instructions, "instructions", false),
    tools: body.tools.map((tool) => {
      if (!isObject(tool) || !isObject(tool.inputSchema)) {
        throw new BadRequest("Each tool needs a name, a description and an inputSchema");
      }
      return {
        name: text(tool.name, "A tool's name", true),
        description: text(tool.description, "A tool's description", true),
        inputSchema: tool.inputSchema,
      };
    }),
  };
}

// The Agent Client Protocol's `auth_required`.
const AUTH_REQUIRED = -32_000;
const SAID = new Set(["text", "thought", "tool", "call"]);

/** Whether `turn` failed before agy took its prompt, which has to be sent again to be heard. */
function isUnheard(turn) {
  const of = events.filter((event) => event.turn === turn);
  const end = of.findLast((event) => event.type === "end");
  return (
    end?.stop === "error" &&
    (end.unheard === true || end.code === AUTH_REQUIRED) &&
    !of.some((event) => SAID.has(event.type))
  );
}

async function postTurn(body) {
  const request = turnRequest(body);
  while (
    activity.kind === "compacting" ||
    ((activity.kind === "starting" || activity.kind === "turn") && activity.run.cancelled)
  ) {
    await activity.done;
  }
  if (activity.kind === "closing") {
    return { status: 503, json: { error: "The bridge is closing" } };
  }
  const active = currentRun();
  const known = state.turns[request.id];
  if (known && !isUnheard(known.turn)) {
    return { status: 200, json: known };
  }
  const own = known ? `${request.id}~${events.length}` : request.id;
  const entry = { turn: active ? active.turn : own, from: events.length };
  state.turns[request.id] = entry;
  state.tools = request.tools;
  saveState();
  if (active) {
    addPrompt(active, () => request.prompt);
  } else {
    startTurn(entry.turn, request);
  }
  return { status: 200, json: entry };
}

function parseResultContent(value) {
  if (!Array.isArray(value)) {
    return undefined;
  }
  const blocks = [];
  for (const item of value) {
    if (!isObject(item)) {
      continue;
    }
    if (item.type === "text" && typeof item.text === "string") {
      blocks.push({ type: "text", text: item.text });
    } else if (
      item.type === "image" &&
      typeof item.data === "string" &&
      typeof item.mimeType === "string"
    ) {
      blocks.push({ type: "image", data: item.data, mimeType: item.mimeType });
    }
  }
  return blocks.length > 0 ? blocks : undefined;
}

function postResult(body) {
  if (
    !isObject(body) ||
    typeof body.id !== "string" ||
    (typeof body.text !== "string" && !Array.isArray(body.content))
  ) {
    throw new BadRequest("A result needs an id and a text or content");
  }
  if (!callIds.has(body.id)) {
    return { status: 404, json: { error: `No call has the id ${body.id}` } };
  }
  const content = parseResultContent(body.content);
  const run = currentRun();
  const answer = run?.calls.get(body.id);
  if (answer) {
    emit(run.turn, "result", { id: body.id });
    answer({
      text: typeof body.text === "string" ? body.text : "",
      content,
      isError: body.isError === true,
    });
  }
  const isDelivered = events.some((event) => event.type === "result" && event.id === body.id);
  return { status: 200, json: { delivered: isDelivered } };
}

async function postCompact() {
  if (activity.kind === "starting" || activity.kind === "turn") {
    return { status: 409, json: { error: "A turn is running" } };
  }
  if (activity.kind === "compacting") {
    return { status: 409, json: { error: "Compaction is already running" } };
  }
  if (activity.kind === "closing") {
    return { status: 503, json: { error: "The bridge is closing" } };
  }
  if (state.session === null) {
    return { status: 200, json: { compacted: false } };
  }
  let finish;
  const done = new Promise((resolve) => {
    finish = resolve;
  });
  const compacting = { kind: "compacting", done, finish };
  activity = compacting;
  try {
    await ensureSession(lastInstructions, state.tools);
    await agy.request("session/prompt", {
      sessionId: liveSession,
      prompt: [{ type: "text", text: "/compact" }],
    });
    keepMemory();
    return {
      status: 200,
      json: {
        compacted: true,
        ...(lastUsed !== null && { used: lastUsed }),
        ...(lastSize !== null && { size: lastSize }),
      },
    };
  } finally {
    if (activity === compacting) {
      activity = { kind: "idle" };
    }
    finish();
  }
}

function count(url, name) {
  const given = Number(url.searchParams.get(name) ?? 0);
  if (!Number.isInteger(given) || given < 0) {
    throw new BadRequest(`${name} must be a whole number`);
  }
  return given;
}

async function getEvents(url, request) {
  const after = count(url, "after");
  const wait = count(url, "wait");
  if (events.length <= after && wait > 0) {
    await new Promise((resolve) => {
      const timer = setTimeout(done, wait);
      function done() {
        clearTimeout(timer);
        waiters.delete(done);
        request.socket.off("close", done);
        resolve();
      }
      waiters.add(done);
      request.socket.on("close", done);
    });
  }
  return { status: 200, json: { events: events.slice(after) } };
}

async function readJson(request) {
  const chunks = [];
  for await (const chunk of request) {
    chunks.push(chunk);
  }
  const raw = Buffer.concat(chunks).toString("utf8");
  if (raw === "") {
    return undefined;
  }
  try {
    return JSON.parse(raw);
  } catch {
    throw new BadRequest("The body is not JSON");
  }
}

function digest(value) {
  return createHash("sha256").update(value).digest();
}

function hasToken(request, expected = TOKEN) {
  return timingSafeEqual(digest(request.headers.authorization ?? ""), digest(`Bearer ${expected}`));
}

async function route(request) {
  const url = new URL(request.url ?? "/", "http://bridge");
  if (url.pathname === "/mcp") {
    if (!hasToken(request, MCP_TOKEN)) {
      return { status: 401, json: { error: "This needs the MCP token" } };
    }
    return serveMcp(request, await readJson(request));
  }
  if (!hasToken(request, TOKEN)) {
    return { status: 401, json: { error: "This needs the bridge's token" } };
  }
  const path = `${request.method} ${url.pathname}`;
  switch (path) {
    case "GET /health":
      return {
        status: 200,
        json: {
          agy: agy?.version ?? null,
          session: state.session,
          turn: currentRun()?.turn ?? null,
          options,
          ...(lastSize !== null && { contextWindow: lastSize }),
          ...(known !== null && { known }),
        },
      };
    case "GET /events":
      return getEvents(url, request);
    case "POST /turns":
      return postTurn(await readJson(request));
    case "POST /results":
      return postResult(await readJson(request));
    case "POST /compact":
      return postCompact();
    case "POST /cancel":
      cancel();
      return { status: 200, json: {} };
    default:
      return { status: 404, json: { error: `Nothing answers ${path}` } };
  }
}

async function answer(request) {
  try {
    return await route(request);
  } catch (error) {
    if (isObject(error) && error.status === 400) {
      return { status: 400, json: { error: error.message } };
    }
    log(`${request.method} ${request.url} failed: ${messageOf(error)}`);
    return { status: 500, json: { error: messageOf(error) } };
  }
}

const server = createServer((request, response) => {
  void answer(request).then(({ status, json, headers }) => {
    response.writeHead(status, {
      ...headers,
      ...(json !== undefined && { "content-type": "application/json" }),
    });
    response.end(json === undefined ? undefined : JSON.stringify(json));
  });
});

function shutDown() {
  activity = { kind: "closing" };
  agy?.stop();
  process.exit(0);
}
process.on("SIGTERM", shutDown);
process.on("SIGINT", shutDown);

server.listen(PORT, HOST, () => {
  log(`listening on ${HOST}:${PORT}`);
  startAgy().catch((error) => log(`agy did not start: ${messageOf(error)}`));
});
