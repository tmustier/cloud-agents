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
  readdirSync,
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

/**
 * What the Worker may ask of this bridge. It replaces a running bridge of another protocol between turns, and one of
 * the same protocol only once its cache would be cold anyway, as a new agy reads all of the conversation anew.
 */
const PROTOCOL = 2;

const MCP_SERVER = "cloud";
/** Our tool that calls another of ours by name, for those agy was not given when its session opened. */
const CALL_TOOL = "call_tool";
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
  remember();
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
    JSON.stringify({
      session,
      known: [...(known ?? []), { epoch: EPOCH, seq }],
      ...(state.given !== undefined && { given: state.given }),
    }),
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
    delete childEnv["BRIDGE_STARTED_BECAUSE"];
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
      onExit(this, reason);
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
/** Why the next `agy` starts: the first of this bridge, or what ended the one before. */
let startsBecause = process.env["BRIDGE_STARTED_BECAUSE"] ?? "the bridge started";
/** Why the running `agy` started, until a session is opened in it. */
let startedBecause = null;
let liveSession = null;
/** What the live session was opened with, and what its model has been told of changes since, in the prompt. */
let opened = null;
let told = null;
/** The instructions and tools the last turn asked for, which a compaction between turns keeps. */
let lastWanted = { instructions: undefined, tools: [] };
/** When agy last finished a model request, as warm as its cache can be. */
let lastRequestAt = 0;
/** agy shortened its context since the session was opened, so what it was told of changes may be gone. */
let isCompacted = false;
let lastUsed = null;
let lastSize = null;
/** The tools of each address the MCP server was given at, as agy lists a session's tools once, when it opens it. */
const listings = new Map();
let options = null;
/** Whether the live session was given its model: agy may name one as current that it has not taken up yet. */
let isModelGiven = false;
/** The slash commands agy offers in the live session. */
let commands = ["goal", "compact", "schedule", "browser", "plan", "grill-me", "teamwork", "learn"];
let activity = { kind: "idle" };

// agent-default (not a user rule): 2027-01-02 — a cache idle this long is as likely gone as kept: of agy's requests of
// over 50,000 tokens from 28 December 2026 to 2 January 2027, half of those after 15 to 30 minutes read nothing from it,
// and all after 90.
const COLD_AFTER_MS = Number(process.env["BRIDGE_COLD_AFTER_MS"] ?? 30 * 60_000);
// agent-default (not a user rule): 2027-01-02 — how much may be told of changes before the session takes them whole.
const MOST_TOLD_BYTES = 16 * 1024;

/**
 * What the saved session was opened with and told of since, kept with it, so that another agy takes it up as it was:
 * an agy that opens it with other instructions or tools reads all of the conversation anew.
 */
function remember() {
  if (opened === null || told === null) {
    return;
  }
  const { instructions, tools } = opened;
  state.given = {
    opened: { instructions, tools },
    ...(told !== opened && {
      told: { instructions: told.instructions, tools: told.tools, bytes: told.bytes },
    }),
    lastRequestAt: Math.max(lastRequestAt, state.given?.lastRequestAt ?? 0),
    ...(isCompacted && { isCompacted: true }),
  };
}

function currentRun() {
  return activity.kind === "starting" || activity.kind === "turn" ? activity.run : null;
}

function startAgy() {
  agyStarting ??= (async () => {
    const started = new Agy(onUpdate, (exited, why) => {
      if (agy === exited) {
        agy = null;
        liveSession = null;
        opened = null;
        told = null;
        startsBecause = why;
      }
    });
    try {
      await started.initialize();
    } catch (error) {
      started.stop();
      throw error;
    }
    agy = started;
    startedBecause = startsBecause;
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

const digestOf = (value) => createHash("sha256").update(JSON.stringify(value)).digest("hex");

/**
 * agy lists the tools of a server once, when a session is opened, and again on `session/resume` only for a server
 * whose address changed (1.6.7; it ignores `notifications/tools/list_changed`). So the address names the tools.
 */
function sessionParams(instructions, tools) {
  const address = digestOf(tools).slice(0, 12);
  listings.set(address, tools);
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
        url: `http://127.0.0.1:${PORT}/mcp?tools=${address}`,
        headers: [{ name: "Authorization", value: `Bearer ${MCP_TOKEN}` }],
      },
    ],
    _meta: { antigravity },
  };
}

/** Takes the saved session up again; the reason it could not, or undefined when it did. */
async function reopenSession(params) {
  isModelGiven = false;
  const sessionCapabilities = agy.capabilities.sessionCapabilities ?? {};
  const method = isObject(sessionCapabilities.resume)
    ? "session/resume"
    : agy.capabilities.loadSession === true
      ? "session/load"
      : null;
  if (method === null) {
    return "agy can't take up a session again";
  }
  try {
    noteOptions(await agy.request(method, { sessionId: state.session, ...params }));
    return undefined;
  } catch (error) {
    log(`${method} of ${state.session} failed, making a new session: ${messageOf(error)}`);
    return `agy could not take it up again: ${messageOf(error).slice(0, 200)}`;
  }
}

/** The heading or tag of the part of `text` that its line `index` is in. */
function partOf(text, index) {
  const lines = text.split("\n");
  let first = Math.min(index, lines.length - 1);
  while (first + 1 < lines.length && lines[first].trim() === "") {
    first++;
  }
  for (let at = first; at >= 0; at--) {
    const heading = /^(<[\w-]+>|#{1,4} .+)$/.exec(lines[at].trim());
    if (heading) {
      return heading[1].slice(0, 80);
    }
  }
  return "the start";
}

function firstDifference(before, after) {
  const old = before.split("\n");
  const now = after.split("\n");
  let index = 0;
  while (index < Math.min(old.length, now.length) && old[index] === now[index]) {
    index++;
  }
  return index;
}

const toolText = ({ name, description, inputSchema }) =>
  `- ${name}: ${description}\n  Its arguments, as JSON Schema: ${JSON.stringify(inputSchema)}`;

/**
 * What to tell the model of the changes since it was last told, in the prompt: a session keeps what it was opened
 * with, and opening it again with more makes agy read all of the conversation anew. Undefined when nothing changed.
 */
function changesSince(before, instructions, tools) {
  const parts = [];
  const changed = [];
  let where;
  if ((before.instructions ?? "") !== (instructions ?? "")) {
    const old = before.instructions ?? "";
    const now = instructions ?? "";
    parts.push(
      `Your instructions from the platform have changed since this session began. What changed, as a unified diff of them:\n\n${unifiedDiff("instructions", old, now)}`,
    );
    changed.push("instructions");
    where = partOf(now, firstDifference(old, now));
  }
  const had = new Map(before.tools.map((tool) => [tool.name, JSON.stringify(tool)]));
  const has = new Set(tools.map(({ name }) => name));
  const added = tools.filter((tool) => had.get(tool.name) !== JSON.stringify(tool));
  const gone = [...had.keys()].filter((name) => !has.has(name));
  if (added.length > 0) {
    parts.push(
      `Tools that are new or changed since this session began. Call them with ${CALL_TOOL} (mcp_${MCP_SERVER}_${CALL_TOOL}), giving a tool's name and its arguments:\n${added.map(toolText).join("\n")}`,
    );
  }
  if (gone.length > 0) {
    parts.push(
      `Tools that are gone since this session began, which no longer work: ${gone.join(", ")}.`,
    );
  }
  if (added.length > 0 || gone.length > 0) {
    changed.push("tools");
  }
  if (parts.length === 0) {
    return undefined;
  }
  const text = `This is automatic, from the platform.\n\n${parts.join("\n\n")}`;
  return { text, changed, where, bytes: Buffer.byteLength(text) };
}

/** Why the session should take its instructions and tools whole now, as its cache is lost or soon will be anyway. */
function takesChangesWhole(telling, since = { isCompacted, lastRequestAt, bytes: told.bytes }) {
  if (since.isCompacted) {
    return "agy compacted the conversation";
  }
  if (Date.now() - since.lastRequestAt > COLD_AFTER_MS) {
    return "its cache had gone cold";
  }
  if (since.bytes + telling.bytes > MOST_TOLD_BYTES) {
    return "the changes were too long to tell";
  }
  return undefined;
}

const configOf = (instructions, tools) => ({ instructions, tools, bytes: 0 });

/**
 * How to take the saved session up in a new agy: as it was opened, with what changed since told in front of the
 * prompt, while its cache may still hold; or with all of it (`whole` says why). Undefined for a session saved before
 * the bridge kept what it was given.
 */
function keptOpening(instructions, tools) {
  const { given } = state;
  if (given === undefined) {
    return undefined;
  }
  const before = given.told ?? configOf(given.opened.instructions, given.opened.tools);
  const telling = changesSince(before, instructions, tools);
  if (telling === undefined) {
    return { opened: given.opened, before };
  }
  const whole = takesChangesWhole(telling, {
    isCompacted: given.isCompacted === true,
    lastRequestAt: given.lastRequestAt ?? 0,
    bytes: before.bytes,
  });
  return whole === undefined ? { opened: given.opened, before, telling } : { whole, telling };
}
const NO_SESSION = "this machine had none";

/**
 * Opens the session for a turn: what has to be told in front of its prompt, whether it was made anew, so that the
 * conversation so far has to be told to it, and what happened to it.
 */
async function ensureSession(instructions, tools = state.tools, hasHistory = false) {
  lastWanted = { instructions, tools };
  if (agy !== null && liveSession !== null) {
    const telling = changesSince(told, instructions, tools);
    if (telling === undefined) {
      return { isNew: false, telling: [] };
    }
    const whole = takesChangesWhole(telling);
    if (whole === undefined) {
      told = { instructions, tools, bytes: told.bytes + telling.bytes };
      saveState();
      return {
        isNew: false,
        telling: [{ type: "text", text: telling.text }],
        session: {
          session: "told",
          changed: telling.changed,
          where: telling.where,
          bytes: telling.bytes,
        },
      };
    }
    const failed = await reopenSession(sessionParams(instructions, tools));
    if (failed === undefined) {
      opened = configOf(instructions, tools);
      told = opened;
      isCompacted = false;
      saveState();
      return {
        isNew: false,
        telling: [],
        session: { session: "applied", why: whole, changed: telling.changed, where: telling.where },
      };
    }
    liveSession = null;
  }
  if (!agy) {
    await startAgy();
  }
  const started = startedBecause ?? undefined;
  startedBecause = null;
  const kept = state.session === null ? undefined : keptOpening(instructions, tools);
  const opening = kept?.opened ?? { instructions, tools };
  const why =
    state.session === null
      ? (state.newBecause ?? NO_SESSION)
      : await reopenSession(sessionParams(opening.instructions, opening.tools));
  isCompacted = false;
  if (why === undefined) {
    liveSession = state.session;
    opened = configOf(opening.instructions, opening.tools);
    const telling = kept?.telling;
    told =
      kept?.opened === undefined
        ? opened
        : telling === undefined
          ? kept.before
          : { instructions, tools, bytes: kept.before.bytes + telling.bytes };
    saveState();
    const changes = telling && {
      changed: telling.changed,
      ...(telling.where !== undefined && { where: telling.where }),
      ...(kept?.opened === undefined ? { why: kept?.whole } : { bytes: telling.bytes }),
    };
    return {
      isNew: false,
      telling: kept?.opened !== undefined && telling ? [{ type: "text", text: telling.text }] : [],
      ...((started !== undefined || changes !== undefined) && {
        session: {
          session: "resumed",
          ...(started !== undefined && { agy: started }),
          ...changes,
        },
      }),
    };
  }
  opened = configOf(instructions, tools);
  told = opened;
  isModelGiven = false;
  const made = await agy.request("session/new", sessionParams(instructions, tools));
  noteOptions(made);
  state.session = String(made.sessionId);
  delete state.newBecause;
  saveState();
  liveSession = state.session;
  // The first session of a conversation is no news, and its first request can't have had a cache.
  const isFirst = why === NO_SESSION && !hasHistory;
  return {
    isNew: true,
    telling: [],
    ...(!isFirst && {
      session: { session: "new", why, ...(started !== undefined && { agy: started }) },
    }),
  };
}

async function setOption(optionId, value) {
  noteOptions(
    await agy.request("session/set_config_option", {
      sessionId: liveSession,
      configId: optionId,
      value,
    }),
  );
  isModelGiven ||= optionId === "model";
}

async function choose(optionId, wanted, mustExist) {
  const option = options?.find((entry) => entry.id === optionId);
  const match = option?.values.find(
    (entry) => entry.value === wanted || String(entry.name).toLowerCase() === wanted.toLowerCase(),
  );
  if (!match && mustExist) {
    // An open session keeps the list it began with, so agy itself decides on a model that came since.
    try {
      await setOption(optionId, wanted);
      return;
    } catch (error) {
      log(`agy refused ${optionId} "${wanted}": ${messageOf(error)}`);
      const offered = option ? option.values.map((entry) => entry.value).join(", ") : "none";
      throw new Error(`agy does not offer ${optionId} "${wanted}". It offers: ${offered}`, {
        cause: error,
      });
    }
  }
  if (!match) {
    log(`agy does not offer ${optionId} "${wanted}"; left as it is`);
    return;
  }
  if (option.current === match.value && (optionId !== "model" || isModelGiven)) {
    return;
  }
  await setOption(optionId, match.value);
}

async function prepare(request) {
  const opening = await ensureSession(
    request.instructions,
    request.tools,
    (request.history ?? "") !== "",
  );
  if (request.model !== undefined) {
    await choose("model", request.model, true);
  }
  if (request.effort !== undefined) {
    await choose("thought_level", request.effort, false);
  }
  return opening;
}

/**
 * agy 1.6.7 runs a slash command that stands between spaces anywhere in a prompt: "/plan" in a quoted sentence has it
 * ask for a plan to be approved before any change. An invisible word joiner after the slash keeps it a word, as T3
 * Code does (github.com/pingdotgg/t3code, MIT). Only a message that begins with one means it.
 */
function asWords(block) {
  if (block.type !== "text" || typeof block.text !== "string" || commands.length === 0) {
    return block;
  }
  const names = commands.map((name) => name.replaceAll(/[^\w-]/g, String.raw`\$&`)).join("|");
  const text = block.text.replaceAll(
    new RegExp(`(?<=\\s)/(?=(?:${names})(?:\\s|$))`, "g"),
    "/\u2060",
  );
  return { ...block, text };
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

/** What `total` has more of than `before`, field by field; null when it has less of any. */
function minus(total, before) {
  const left = {};
  for (const field of USAGE_FIELDS) {
    if (typeof total[field] === "number") {
      const more = total[field] - (before[field] ?? 0);
      if (more < 0) {
        return null;
      }
      left[field] = more;
    }
  }
  return left;
}

const isNothing = (usage) => USAGE_FIELDS.every((field) => !usage[field]);

/** A request's size as `usage_update` gives it in `used`: what it read, cached or not, and what it wrote. */
const sizeOf = (usage) =>
  usage.totalTokens ??
  (usage.inputTokens ?? 0) +
    (usage.cachedReadTokens ?? 0) +
    (usage.cachedWriteTokens ?? 0) +
    (usage.outputTokens ?? 0);

/**
 * One model request's usage, from agy's `turnUsage`: a running total of the prompt being answered, which starts again
 * from nothing when a second prompt steers the turn (agy 1.6.7 then answers the first at once). `used`, the size of
 * the request just made, tells a total that goes on from `before` from one that started again. Null for an update
 * that adds nothing.
 */
function requestOf(before, total, used) {
  const since = before === null ? total : minus(total, before);
  if (since !== null && isNothing(since)) {
    return null;
  }
  if (since === null) {
    return total;
  }
  if (used === undefined || sizeOf(since) === used || sizeOf(total) !== used) {
    return since;
  }
  return total;
}

/** What `total` has more of than `counted`, for what was not counted as it came. */
function remainderUsage(total, counted) {
  if (!total) {
    return null;
  }
  if (!counted) {
    return total;
  }
  const extra = {};
  for (const field of USAGE_FIELDS) {
    if (typeof total[field] === "number") {
      const diff = total[field] - (counted[field] ?? 0);
      if (diff > 0) {
        extra[field] = diff;
      }
    }
  }
  return Object.keys(extra).length > 0 ? extra : null;
}

const CONVERSATIONS = join(homedir(), CLI_HOME, "conversations");
// agy 1.6.7 writes its own compaction of a conversation as a step of this type, with the usage of its request.
const COMPACTION_STEP = 23;

/** The fields of a protocol buffer message, each with the values it has: numbers, or bytes for the rest. */
function fieldsOf(bytes) {
  const found = new Map();
  let at = 0;
  const varint = () => {
    let value = 0;
    for (let scale = 1; ; scale *= 128) {
      const byte = bytes[at];
      at += 1;
      if (byte === undefined) {
        throw new Error("a number runs past the end of its message");
      }
      value += (byte & 127) * scale;
      if (byte < 128) {
        return value;
      }
    }
  };
  while (at < bytes.length) {
    const tag = varint();
    const field = Math.floor(tag / 8);
    const wire = tag % 8;
    let value;
    if (wire === 0) {
      value = varint();
    } else if (wire === 2) {
      const length = varint();
      value = bytes.subarray(at, at + length);
      at += length;
    } else if (wire === 1 || wire === 5) {
      at += wire === 1 ? 8 : 4;
      continue;
    } else {
      throw new Error(`wire type ${wire} is not known`);
    }
    found.set(field, [...(found.get(field) ?? []), value]);
  }
  return found;
}

const numberIn = (fields, field) => {
  const value = fields.get(field)?.[0];
  return typeof value === "number" ? value : 0;
};

const bytesIn = (fields, field) => {
  const value = fields.get(field)?.[0];
  return typeof value === "object" ? value : undefined;
};

/**
 * The usage of a model request in agy's conversation database, with the id of its response. The field numbers are
 * those T3 Code reads (github.com/pingdotgg/t3code, MIT, `antigravityUsageReader.ts`); agy 1.6.7 matched the stream.
 */
function storedUsage(bytes) {
  const fields = fieldsOf(bytes);
  const thought = numberIn(fields, 9);
  const usage = {
    inputTokens: numberIn(fields, 2),
    cachedReadTokens: numberIn(fields, 5),
    cachedWriteTokens: numberIn(fields, 4),
    outputTokens: Math.max(numberIn(fields, 3), thought + numberIn(fields, 10)),
    thoughtTokens: thought,
  };
  const id = [11, 7, 12].map((field) => bytesIn(fields, field)).find(Boolean);
  return { usage, id: id === undefined ? undefined : Buffer.from(id).toString("utf8") };
}

const maxUsage = (one, other) => {
  const most = {};
  for (const field of USAGE_FIELDS) {
    if (field in one) {
      most[field] = Math.max(one[field], other[field] ?? 0);
    }
  }
  return most;
};

/**
 * The model requests agy wrote down for `session` after its step `after`: the one of each step, and the tries again
 * it keeps beside it, of which those with the same response id are one request. Undefined without a database.
 */
function storedRequests(session, after, before = Infinity) {
  const path = join(CONVERSATIONS, `${session}.db`);
  if (session === null || !existsSync(path)) {
    return undefined;
  }
  const database = new DatabaseSync(path, { readOnly: true });
  try {
    const rows = database
      .prepare("SELECT idx, step_type, metadata FROM steps WHERE idx > ? ORDER BY idx")
      .all(after)
      .filter(({ idx }) => idx < before);
    const byId = new Map();
    const requests = [];
    for (const { step_type: type, metadata } of rows) {
      if (!ArrayBuffer.isView(metadata)) {
        continue;
      }
      const fields = fieldsOf(metadata);
      const tries = (fields.get(28) ?? []).flatMap((value) =>
        typeof value === "object" ? [bytesIn(fieldsOf(value), 2)] : [],
      );
      for (const bytes of [bytesIn(fields, 9), ...tries]) {
        if (bytes === undefined) {
          continue;
        }
        const { usage, id } = storedUsage(bytes);
        if (isNothing(usage)) {
          continue;
        }
        const known = id === undefined ? undefined : byId.get(id);
        if (known === undefined) {
          const request = { usage, ...(type === COMPACTION_STEP && { isCompaction: true }) };
          requests.push(request);
          if (id !== undefined) {
            byId.set(id, request);
          }
        } else {
          known.usage = maxUsage(known.usage, usage);
        }
      }
    }
    return { last: rows.at(-1)?.idx ?? after, requests };
  } finally {
    database.close();
  }
}

const SUBAGENT_STEP = 101;
const STEP_RUNNING = 2;

/** Whether a conversation was begun by a message of one of `parents`, as that of a subagent is (agy 1.6.7). */
function isBegunBy(parents, database) {
  const first = database.prepare("SELECT step_type, step_payload FROM steps WHERE idx = 0").get();
  if (first?.step_type !== SUBAGENT_STEP || !ArrayBuffer.isView(first.step_payload)) {
    return false;
  }
  const payload = Buffer.from(first.step_payload).toString("latin1");
  return parents.some((parent) => payload.includes(`sender=${parent}`));
}

/** What the subagents of the session used since they were last looked at: agy tells nothing of it in the stream. */
function subagentUsage(session) {
  if (session === null || !existsSync(CONVERSATIONS)) {
    return null;
  }
  const seen = state.subagents ?? {};
  const others = readdirSync(CONVERSATIONS).flatMap((file) =>
    file.endsWith(".db") && file !== `${session}.db` ? [file.slice(0, -3)] : [],
  );
  const family = [session];
  let used = null;
  for (let hasGrown = true; hasGrown;) {
    hasGrown = false;
    for (const id of others) {
      if (family.includes(id)) {
        continue;
      }
      const database = new DatabaseSync(join(CONVERSATIONS, `${id}.db`), { readOnly: true });
      let running;
      try {
        if (seen[id] === undefined && !isBegunBy(family, database)) {
          continue;
        }
        running = database
          .prepare("SELECT MIN(idx) AS first FROM steps WHERE status = ?")
          .get(STEP_RUNNING)?.first;
      } finally {
        database.close();
      }
      family.push(id);
      hasGrown = true;
      const before = typeof running === "number" ? running : Infinity;
      const { last, requests } = storedRequests(id, seen[id] ?? -1, before);
      seen[id] = last;
      for (const { usage } of requests) {
        used = used === null ? usage : addUsage(used, usage);
      }
    }
  }
  if (family.length > 1) {
    state.subagents = seen;
    saveState();
  }
  return used;
}

/** The index of the last step agy wrote for `session`, -1 before the first. */
function lastStep(session) {
  const path = join(CONVERSATIONS, `${session}.db`);
  if (session === null || !existsSync(path)) {
    return -1;
  }
  const database = new DatabaseSync(path, { readOnly: true });
  try {
    const row = database.prepare("SELECT MAX(idx) AS last FROM steps").get();
    return typeof row?.last === "number" ? row.last : -1;
  } catch (error) {
    log(`the steps of ${session} could not be read: ${messageOf(error)}`);
    return -1;
  } finally {
    database.close();
  }
}

const CHECKED = ["inputTokens", "cachedReadTokens", "cachedWriteTokens", "outputTokens"];

const sumOf = (usages) =>
  Object.fromEntries(
    CHECKED.map((field) => [field, usages.reduce((sum, usage) => sum + (usage[field] ?? 0), 0)]),
  );

/**
 * How the requests counted in a turn compare with those agy wrote down, and what it wrote down that the turn did not
 * count. The two agreed on every request in agy 1.6.7, which writes a request down before it reports it.
 */
function checkedUsage(run) {
  try {
    const stored = storedRequests(run.session, run.stepsBefore);
    if (stored === undefined) {
      return { checked: { error: "agy has no database of this session" } };
    }
    if (stored.requests.some(({ isCompaction }) => isCompaction)) {
      isCompacted = true;
    }
    const database = sumOf(stored.requests.map(({ usage }) => usage));
    const stream = sumOf(run.requests);
    const agrees =
      stored.requests.length === run.requests.length &&
      CHECKED.every((field) => database[field] === stream[field]);
    return {
      checked: {
        requests: stored.requests.length,
        agrees,
        ...(!agrees && { database, stream, streamRequests: run.requests.length }),
      },
      missing: remainderUsage(database, sumOf(run.counted === null ? [] : [run.counted])),
    };
  } catch (error) {
    log(`the usage of turn ${run.turn} could not be checked: ${messageOf(error)}`);
    return { checked: { error: messageOf(error) } };
  }
}

// agy 1.6.7 writes an error down as a step of this type, shows it as a message of its own that starts with this sign,
// and answers the prompt with `end_turn` all the same, so only the step tells it from an answer.
const ERROR_STEP = 17;
const ANSWER_STEP = 15;
const STEP_DONE = 3;
const NOTICE = "⚠";

const textIn = (fields, field) => {
  const bytes = bytesIn(fields, field);
  return bytes === undefined ? undefined : Buffer.from(bytes).toString("utf8");
};

function jsonIn(text) {
  try {
    const value = JSON.parse(text ?? "");
    return isObject(value) ? value : undefined;
  } catch {
    return undefined;
  }
}

const UNITS_MS = { ms: 1, s: 1000, m: 60_000, h: 3_600_000 };

/** A duration as Go writes it, "2h49m10.45s", in milliseconds. */
function durationIn(text) {
  const parts = [...String(text ?? "").matchAll(/(\d+(?:\.\d+)?)(ms|h|m|s)/g)];
  return parts.length === 0
    ? undefined
    : parts.reduce((sum, [, count, unit]) => sum + Number(count) * UNITS_MS[unit], 0);
}

function resetOf(details, message) {
  const metadata = details.map((detail) => detail.metadata).filter(isObject);
  const at = metadata.map((one) => Date.parse(one.quotaResetTimeStamp)).find(Number.isFinite);
  if (at !== undefined) {
    return at;
  }
  const delay =
    metadata.map((one) => durationIn(one.quotaResetDelay)).find(Number.isFinite) ??
    details.map((detail) => durationIn(detail.retryDelay)).find(Number.isFinite) ??
    durationIn(/\bResets in ((?:\d+(?:\.\d+)?(?:ms|h|m|s))+)/.exec(message)?.[1]);
  return delay === undefined ? undefined : Date.now() + delay;
}

// What Google refuses in a saved conversation, and then refuses with every later prompt of that session. From T3 Code
// (github.com/pingdotgg/t3code, MIT, `AntigravityTurnOutcome.ts`).
const STUCK = [
  /\bmessages\.\d+\.content\.\d+(?:\.thinking\.signature: Field required|: Invalid `signature` in `thinking` block)/,
  /\bmediaresolve: request inline media budget exceeded\b/,
  /\bUnable to process input: the file or media data is empty, corrupted, or malformed\./,
  /\bINVALID_MEDIA\b/,
];
const UNAVAILABLE = /\bnot available in your location\b/;

function withConsequences(failure, all) {
  return {
    ...failure,
    ...(STUCK.some((pattern) => pattern.test(all)) && { stuck: true }),
    ...(UNAVAILABLE.test(all) && { unavailable: true }),
  };
}

/** An error step: what agy shows of it, and what Google's API answered, if it did. */
function storedError(payload) {
  const step = bytesIn(fieldsOf(payload), 24);
  const error = step === undefined ? undefined : bytesIn(fieldsOf(step), 3);
  if (error === undefined) {
    return undefined;
  }
  const fields = fieldsOf(error);
  const shown = textIn(fields, 1);
  const cause = textIn(fields, 2);
  const message = shown || cause || "No reason was given.";
  const answered = textIn(fields, 5);
  const body = jsonIn(answered)?.error;
  const details =
    isObject(body) && Array.isArray(body.details) ? body.details.filter(isObject) : [];
  const reason = details.map((detail) => detail.reason).find((one) => typeof one === "string");
  const metadata = details.map((detail) => detail.metadata).find(isObject) ?? {};
  const http = numberIn(fields, 7);
  const resetsAt = resetOf(details, message);
  return withConsequences(
    {
      message,
      ...(cause && cause !== message && { cause: cause.slice(0, 1000) }),
      ...(http >= 400 && { http }),
      ...(typeof body?.status === "string" && { status: body.status }),
      ...(reason !== undefined && { reason }),
      ...(typeof metadata.model === "string" && { model: metadata.model }),
      ...(typeof metadata.validation_url === "string" && { verifyAt: metadata.validation_url }),
      ...(resetsAt !== undefined && { resetsAt }),
    },
    [message, cause, answered].join("\n"),
  );
}

/** The errors agy wrote down since the turn began, and whether it ended on one. Undefined when it wrote nothing down. */
function errorsOf(run) {
  const path = join(CONVERSATIONS, `${run.session}.db`);
  if (run.session === null || !existsSync(path)) {
    return undefined;
  }
  try {
    const database = new DatabaseSync(path, { readOnly: true });
    try {
      const last = database
        .prepare("SELECT idx, step_type FROM steps WHERE idx > ? ORDER BY idx DESC LIMIT 1")
        .get(run.stepsBefore);
      if (last === undefined) {
        return undefined;
      }
      const errors = database
        .prepare("SELECT idx, step_payload FROM steps WHERE idx > ? AND step_type = ? ORDER BY idx")
        .all(run.stepsBefore, ERROR_STEP)
        .flatMap(({ idx, step_payload: payload }) => {
          const error = ArrayBuffer.isView(payload) ? storedError(payload) : undefined;
          return [{ idx, error: error ?? { message: "No reason was given." } }];
        });
      const final = errors.find(({ idx }) => idx === last.idx)?.error;
      const hasAnswered =
        database
          .prepare("SELECT 1 FROM steps WHERE idx > ? AND step_type = ? AND status = ? LIMIT 1")
          .get(run.stepsBefore, ANSWER_STEP, STEP_DONE) !== undefined;
      return {
        errors: errors.map(({ error }) => error),
        final: final && { ...final, ...(hasAnswered && { reached: true }) },
      };
    } finally {
      database.close();
    }
  } catch (error) {
    log(`the errors of turn ${run.turn} could not be read: ${messageOf(error)}`);
    return undefined;
  }
}

const isNotice = (text) => text.trimStart().startsWith(NOTICE);
const wordsOfNotice = (text) => text.trim().slice(NOTICE.length).trim();

const LOST_STREAM = /\bstream reading error: unexpected EOF\b/;

/** A session whose every answer breaks off before a word is stuck, as T3 Code saw with agy 1.6.6 and 1.6.7. */
function afterLostStreams(failure) {
  const isLost = !failure.reached && LOST_STREAM.test(failure.cause ?? "");
  const isStuck = isLost && state.lostStream === true;
  if (isLost && !isStuck) {
    state.lostStream = true;
  } else {
    delete state.lostStream;
  }
  saveState();
  return isStuck ? { ...failure, stuck: true } : failure;
}

/** Why a turn failed that agy ended as it ends one that went well. */
function failureOf(run) {
  if (run.cancelled || run.sent === 0 || (run.last.stop !== "end" && run.last.stop !== "refused")) {
    return undefined;
  }
  const stored = errorsOf(run);
  if (stored !== undefined) {
    return stored.final && afterLostStreams(stored.final);
  }
  // Should a later agy write its steps down in another way: no answer of a model comes without a token.
  const outputTokens = run.promptUsage?.outputTokens ?? run.counted?.outputTokens ?? 0;
  const text = run.possibleSilence ?? "";
  if (run.hasActivity || outputTokens > 0 || !isNotice(text)) {
    return undefined;
  }
  const message = wordsOfNotice(text);
  const resetsAt = resetOf([], message);
  return withConsequences({ message, ...(resetsAt !== undefined && { resetsAt }) }, message);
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
    /** Why the next turn needs a new session, if it does. */
    rebuildSession: undefined,
    cancelled: false,
    last: { stop: "end" },
    /** Why the turn failed, if agy says so only in its steps. */
    failure: undefined,
    reported: null,
    requests: [],
    counted: null,
    promptUsage: null,
    session: null,
    stepsBefore: -1,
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
  run.ready = prepare(request).then((opening) => {
    if (activity.kind === "starting" && activity.run === run) {
      activity = { kind: "turn", run, done: run.ended };
    }
    run.session = liveSession;
    run.stepsBefore = lastStep(liveSession);
    if (opening.session !== undefined) {
      emit(run.turn, "session", opening.session);
    }
    bookOutsideTurns(run);
    return opening;
  });
  addPrompt(run, ({ isNew, telling }) => [
    ...telling,
    ...withEarlier(request.prompt, isNew, request),
  ]);
}

/** Counts in this turn the requests agy made between turns, as for a compaction, which no turn counted. */
function bookOutsideTurns(run) {
  const outside = state.outside ?? [];
  if (outside.length === 0) {
    return;
  }
  for (const { usage, about } of outside) {
    emit(run.turn, "usage", { usage, request: true, about });
  }
  delete state.outside;
  saveState();
}

function countRequest(run, request, used) {
  run.requests.push(request);
  run.counted = run.counted ? addUsage(run.counted, request) : request;
  lastRequestAt = Date.now();
  if (used !== undefined && sizeOf(request) !== used) {
    log(`turn ${run.turn}: a request of ${sizeOf(request)} tokens, where agy said it used ${used}`);
  }
}

function addPrompt(run, blocksFor) {
  run.open += 1;
  run.ready
    .then(async (opening) => {
      if (run.cancelled) {
        return { stop: "cancelled" };
      }
      if (!agy) {
        throw new Error("agy is not running");
      }
      run.sent += 1;
      const result = await agy.request("session/prompt", {
        sessionId: liveSession,
        prompt: blocksFor(opening).map(asWords),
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
      run.failure = failureOf(run);
      const left = run.failure === undefined ? commandsLeft(run) : [];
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

// agy can keep generating its next user prompt as assistant text after NO_REPLY, even across ACP chunks, and says what
// went wrong as if the model said it. Either is held back until the message ends.
function say(run, chunk, message) {
  if (message !== run.message) {
    endMessage(run);
    run.message = message;
  }
  if (run.possibleSilence !== undefined) {
    run.possibleSilence += chunk;
    const start = run.possibleSilence.trimStart();
    if ("NO_REPLY".startsWith(start) || start.startsWith("NO_REPLY") || isNotice(start)) {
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

/** Whether a message is agy's word about an error and not the model's. */
function isOfAgy(run, text) {
  const words = wordsOfNotice(text);
  return (
    run.failure !== undefined ||
    errorsOf(run)?.errors.some(
      ({ message, cause }) => words.startsWith(message) || (cause && words.startsWith(cause)),
    ) === true
  );
}

function finishText(run) {
  const text = run.possibleSilence;
  run.possibleSilence = "";
  if (!text) {
    return;
  }
  if (isNotice(text) && isOfAgy(run, text)) {
    log(`turn ${run.turn}: agy said ${text.trim().slice(0, 300)}`);
    return;
  }
  run.hasActivity = true;
  run.hasSaid = true;
  if (/^\s*NO_REPLY\s+user\s+<USER_REQUEST>\s*\[source=/.test(text)) {
    appendFileSync(join(DIR, "quarantined.jsonl"), `${JSON.stringify({ turn: run.turn, text })}\n`);
    run.rebuildSession = "agy made up a message from its user, which was kept out";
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
  const { failure } = run;
  if (failure !== undefined) {
    const { message, unavailable, stuck } = failure;
    run.last = { stop: "error", error: message, ...(unavailable && { unheard: true }) };
    if (unavailable) {
      run.rebuildSession = "agy said this feature is not available in its location";
    } else if (stuck) {
      run.rebuildSession = "Google refused what the session had saved";
    }
  }
  if (run.hasSaid) {
    endMessage(run);
  } else {
    finishText(run);
  }
  if (run.rebuildSession !== undefined) {
    liveSession = null;
    state.session = null;
    state.newBecause = run.rebuildSession;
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
  const uncounted = (usage, about) => {
    emit(run.turn, "usage", {
      ...(run.used !== undefined && { used: run.used }),
      ...(size !== undefined && { size }),
      usage,
      about,
    });
    run.counted = run.counted ? addUsage(run.counted, usage) : usage;
  };
  const extra = remainderUsage(run.promptUsage, run.counted);
  if (extra) {
    uncounted(extra, "answer");
  }
  const { checked, missing } = run.sent > 0 ? checkedUsage(run) : {};
  if (missing) {
    uncounted(missing, "database");
  }
  try {
    const used = run.sent > 0 ? subagentUsage(run.session) : null;
    if (used !== null) {
      uncounted(used, "subagents");
    }
  } catch (error) {
    log(`the usage of subagents in turn ${run.turn} could not be read: ${messageOf(error)}`);
  }
  const total = run.counted;
  emit(run.turn, "end", {
    stop: run.cancelled ? "cancelled" : stop,
    ...(error !== undefined && { error }),
    ...(code !== undefined && { code }),
    ...(failure !== undefined && { failure }),
    ...(stop === "error" && (run.sent === 0 || unheard === true) && { unheard: true }),
    ...(total && { usage: total }),
    ...(checked !== undefined && { checked }),
    ...(run.used !== undefined && { used: run.used }),
    ...(size !== undefined && { size }),
  });
  if ((activity.kind === "starting" || activity.kind === "turn") && activity.run === run) {
    activity = { kind: "idle" };
  }
  run.end();
  saveState();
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
  // agy calls a command that ran "completed" whatever its exit code was.
  const exitCode = update.rawOutput?.exit_code ?? update.rawOutput?.exitCode;
  const hasFailed = update.status === "completed" && typeof exitCode === "number" && exitCode !== 0;
  const tool = {
    ...before,
    ...(typeof update.title === "string" && { title: update.title }),
    ...(typeof update.kind === "string" && { kind: update.kind }),
    ...(update.rawInput !== undefined && { input: update.rawInput }),
    ...(typeof update.status === "string" && {
      status: hasFailed ? "failed" : (TOOL_STATUS[update.status] ?? before.status),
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
  if (update.sessionUpdate === "available_commands_update") {
    const offered = Array.isArray(update.availableCommands) ? update.availableCommands : [];
    commands = offered.filter(isObject).map(({ name }) => String(name));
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
    const total = usageOf(update);
    const request = total === null ? null : requestOf(run.reported, total, used);
    if (total !== null) {
      run.reported = total;
    }
    if (request !== null) {
      countRequest(run, request, used);
    }
    if (used !== undefined || size !== undefined || request !== null) {
      emit(run.turn, "usage", {
        ...(used !== undefined && { used }),
        ...(size !== undefined && { size }),
        ...(request !== null && { usage: request, request: true }),
      });
    }
    return;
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

async function answerMcp(message, tools) {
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
      return reply({ tools });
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

async function serveMcp(request, body, address) {
  if (request.method !== "POST") {
    return { status: 405, headers: { allow: "POST" } };
  }
  const tools = listings.get(address ?? "") ?? state.tools;
  const messages = Array.isArray(body) ? body : [body];
  const answers = (await Promise.all(messages.map((message) => answerMcp(message, tools)))).filter(
    (answer) => answer !== null,
  );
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
    if (agy === null || liveSession === null) {
      await ensureSession(lastWanted.instructions, lastWanted.tools);
    }
    const result = await agy.request("session/prompt", {
      sessionId: liveSession,
      prompt: [{ type: "text", text: "/compact" }],
    });
    isCompacted = true;
    const usage = usageOf(result);
    if (usage !== null) {
      lastRequestAt = Date.now();
      state.outside = [...(state.outside ?? []), { usage, about: "compaction" }];
      saveState();
    }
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
    return serveMcp(request, await readJson(request), url.searchParams.get("tools"));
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
          protocol: PROTOCOL,
          isWarm: lastRequestAt > 0 && Date.now() - lastRequestAt < COLD_AFTER_MS,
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
