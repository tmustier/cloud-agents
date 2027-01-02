import { head } from "./clip.ts";
import type { AssistantMessage } from "@earendil-works/pi-ai";
import type { EntryRecord } from "@earendil-works/pi-durable";
import { DecisionStore } from "./decisions";
import { checkerOf } from "./last-exchange";
import { readAppEvents } from "./app-events";
import type { AppBatch, AppEvent } from "./app-events";
import { PageUse } from "./page-use";
import type { UseWindow, VisitEvents } from "./page-use";
import { isJsonObject } from "./parse";
import { CODEMODE, keptCallsIn } from "./script-calls.ts";
import { withoutSender } from "./pi-session/input";
import { isAgentBusy } from "./protocol";
import type { SessionAgent } from "./session-agents";
import type { SandboxEvent } from "./sandbox-usage";
import type { StartingContext } from "./context-parts";
import type { Sql } from "./sql";

// A Durable Object's row holds 2 MB, and a character takes up to 4 bytes.
// agent-default (not a user rule): 2026-12-26 — the longest text or tool input a row of the sessions database keeps.
const MAX_CELL_CHARS = 100_000;

const DAY_MS = 24 * 60 * 60 * 1000;
// agent-rule (not a user rule): 2026-12-30 — Thomas answered "Yes, 7 days" to "Keep full text in Sessions for 7 days, then fetch older tool output from each agent's own transcript?"
const WHOLE_FOR_MS = 7 * DAY_MS;
// agent-default (not a user rule): 2026-12-30 — shorter tool results stay whole; of longer ones, what text keeps.
const TRIM_FROM_CHARS = 4000;
const KEPT_HEAD_CHARS = 600;
const KEPT_TAIL_CHARS = 400;
// agent-default (not a user rule): 2026-12-30 — how long rows stay in the database before they move to the archive in R2.
const HOT_FOR_MS = 28 * DAY_MS;
// agent-rule (not a user rule): 2026-12-30 — Thomas answered "Check Basin, then build" to a plan with "a small hot database of recent weeks only, kept under about 6 GB"; past it, the oldest rows move first, whatever their age.
const HOT_CAP_BYTES = 6_000_000_000;
// agent-default (not a user rule): 2026-12-30 — rows looked at, and of an export page, per call.
const LOOK_ROWS = 2000;

// agent-default (not a user rule): 2026-12-30 — how long what happened in the page is kept.
const APP_BATCHES_MS = 30 * 24 * 60 * 60 * 1000;
const APP_BATCHES_FORGOTTEN = 10;

export type MessageRow = {
  entry: number;
  seq: number;
  kind: string;
  at: number | null;
  role: "user" | "assistant" | "tool_result";
  source: string | null;
  author: string | null;
  model: string | null;
  text: string;
  inputTokens: number | null;
  outputTokens: number | null;
  cacheReadTokens: number | null;
  cacheWriteTokens: number | null;
  cost: number | null;
  stopReason: string | null;
  error: string | null;
  toolCallId: string | null;
  toolName: string | null;
  isError: number | null;
  durationMs: number | null;
  feedback?: string;
};

export type ToolCallRow = {
  entry: number;
  callId: string;
  name: string;
  arguments: string;
  at: number | null;
};

export type SessionPage = {
  messages: Array<MessageRow>;
  toolCalls: Array<ToolCallRow>;
  through: number;
  complete?: boolean;
};

type SourceEntry = Pick<EntryRecord, "kind" | "model" | "data"> & { readonly id: number };

function clip(text: string): string {
  const kept = head(text, MAX_CELL_CHARS);
  return kept === text ? text : `${kept}\n… ${text.length - kept.length} characters left out`;
}

function textOf(content: string | ReadonlyArray<{ type: string; text?: string }>): string {
  return typeof content === "string"
    ? content
    : content
        .flatMap((part) => (part.type === "text" && part.text !== undefined ? [part.text] : []))
        .join("\n");
}

type TrialEvent = {
  agentId: string;
  at: number;
  event: string;
  provider: "cloudflare" | "e2b" | "sailbox";
  startedAt?: number;
  totalMs?: number;
  from?: string;
  stage?: string;
  feature?: string;
  machineId?: string;
  first?: boolean;
};

export type TrialMetrics = {
  e2bIds: Array<{ agentId: string; machineId: string }>;
  carryIn: Array<{ agentId: string; provider: TrialEvent["provider"] }>;
  active: Array<{ agentId: string; activeMs: number }>;
  events: Array<TrialEvent>;
  tests: Array<{ agentId: string; at: number; command: string; ms: number; failed: boolean }>;
};

function foregroundTest(shell: string): string | undefined {
  const line = shell.trim().replaceAll(/>&\d+/g, " ");
  if (/^npm\s+run\s+check\s*&&\s*npm\s+test$/.test(line)) {
    return "npm run check && npm test";
  }
  if (/[;&|`\n\r]|\$\(/.test(line)) {
    return undefined;
  }
  const match =
    /^(?:time\s+)?npm\s+(?:run\s+)?(test(?::(?:state|offline|ui|loads|e2e(?::smoke)?))?|check(?::(?:rpc|specs|clients))?)(?=\s|>|$)/.exec(
      line,
    );
  const script = match?.[1];
  if (script === undefined) {
    return undefined;
  }
  return script === "test" ? "npm test" : `npm run ${script}`;
}

const EMPTY = {
  source: null,
  author: null,
  model: null,
  inputTokens: null,
  outputTokens: null,
  cacheReadTokens: null,
  cacheWriteTokens: null,
  cost: null,
  stopReason: null,
  error: null,
  toolCallId: null,
  toolName: null,
  isError: null,
  durationMs: null,
} as const;

export type RequestCost = Pick<
  MessageRow,
  "model" | "inputTokens" | "outputTokens" | "cacheReadTokens" | "cacheWriteTokens" | "cost"
>;

export function costOf(
  message: Pick<AssistantMessage, "provider" | "model" | "usage">,
): RequestCost {
  const { usage } = message;
  return {
    model: `${message.provider}/${message.model}`,
    inputTokens: usage.input,
    outputTokens: usage.output,
    cacheReadTokens: usage.cacheRead,
    cacheWriteTokens: usage.cacheWrite,
    cost: usage.cost.total,
  };
}

export function rowsOf(
  entries: ReadonlyArray<SourceEntry>,
  summaries: ReadonlyMap<number, RequestCost> = new Map(),
): Pick<SessionPage, "messages" | "toolCalls"> {
  const messages: Array<MessageRow> = [];
  const toolCalls: Array<ToolCallRow> = [];
  for (const entry of entries) {
    const data = isJsonObject(entry.data) ? entry.data : {};
    const sender = checkerOf(entry) ?? {
      source: typeof data["source"] === "string" ? data["source"] : null,
      author: typeof data["author"] === "string" ? data["author"] : null,
    };
    (entry.model ?? []).forEach((message, seq) => {
      const base = { entry: entry.id, seq, kind: entry.kind, at: message.timestamp };
      if (message.role === "user") {
        messages.push({
          ...EMPTY,
          ...base,
          ...sender,
          ...summaries.get(entry.id),
          role: "user",
          text: clip(textOf(withoutSender(entry, message.content))),
        });
      } else if (message.role === "assistant") {
        messages.push({
          ...EMPTY,
          ...base,
          ...costOf(message),
          role: "assistant",
          text: clip(textOf(message.content)),
          stopReason: message.stopReason,
          error: message.errorMessage ?? null,
          durationMs: message.durationMs ?? null,
        });
        for (const part of message.content) {
          if (part.type === "toolCall") {
            toolCalls.push({
              entry: entry.id,
              callId: part.id,
              name: part.name,
              arguments: clip(JSON.stringify(part.arguments)),
              at: message.timestamp,
            });
          }
        }
      } else if (message.role === "toolResult") {
        const result: MessageRow = {
          ...EMPTY,
          ...base,
          role: "tool_result",
          text: clip(textOf(message.content)),
          toolCallId: message.toolCallId,
          toolName: message.toolName,
          isError: message.isError ? 1 : 0,
          durationMs: message.durationMs ?? null,
        };
        if (
          FEEDBACK_TOOLS.includes(message.toolName) &&
          !message.isError &&
          isJsonObject(message.details)
        ) {
          result.feedback = JSON.stringify(message.details);
        }
        messages.push(result);
        if (message.toolName === CODEMODE) {
          const script = toolCalls.findLast(({ callId }) => callId === message.toolCallId);
          for (const call of keptCallsIn(message.details, message.toolCallId)) {
            toolCalls.push({
              entry: script?.entry ?? entry.id,
              callId: call.callId,
              name: call.name,
              arguments: JSON.stringify(call.arguments),
              at: message.timestamp,
            });
          }
        }
      }
    });
  }
  return { messages, toolCalls };
}

const FEEDBACK_TOOLS = ["papercut", "feedback"];

function renamePapercuts(sql: Sql): void {
  const [old] = sql
    .exec("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'papercut_results'")
    .toArray();
  if (old !== undefined) {
    sql.exec("DROP VIEW IF EXISTS papercuts");
    sql.exec("ALTER TABLE papercut_results RENAME TO feedback_results");
  }
}

const turnsOf = (where: string) => `WITH starts AS (
    SELECT agent_id, entry, at, source, author,
      LEAD(entry) OVER (PARTITION BY agent_id ORDER BY entry, seq) AS next_entry
    FROM messages WHERE role = 'user' ${where})
  INSERT INTO turns (agent_id, first_entry, next_entry, source, author, started_at, ended_at, seconds, model_calls,
    tool_results, cost)
  SELECT s.agent_id, s.entry, s.next_entry, s.source, s.author, s.at, MAX(m.at), (MAX(m.at) - s.at) / 1000.0,
    SUM(m.role = 'assistant'), SUM(m.role = 'tool_result'), COALESCE(SUM(m.cost), 0)
  FROM starts s JOIN messages m ON m.agent_id = s.agent_id AND m.entry >= s.entry
    AND m.entry < COALESCE(s.next_entry, ${Number.MAX_SAFE_INTEGER})
  GROUP BY s.agent_id, s.entry`;

type Turn = {
  firstEntry: number;
  nextEntry: number | null;
  source: string | null;
  author: string | null;
  startedAt: number | null;
  endedAt: number | null;
  modelCalls: number;
  toolResults: number;
  cost: number;
  isNew: boolean;
};

function byEntry(rows: ReadonlyArray<MessageRow>): Array<Array<MessageRow>> {
  const groups: Array<Array<MessageRow>> = [];
  for (const row of rows) {
    const group = groups.at(-1);
    if (group?.[0]?.entry === row.entry) {
      group.push(row);
    } else {
      groups.push([row]);
    }
  }
  return groups;
}

const latest = (a: number | null, b: number | null) =>
  a === null ? b : b === null ? a : Math.max(a, b);

// Without a rowid: Cloudflare bills a row written for each index a row is in, and the rowid would be one more.
const TOOL_CALLS = (name: string) => `CREATE TABLE IF NOT EXISTS ${name} (
    agent_id TEXT NOT NULL, entry INTEGER NOT NULL, call_id TEXT NOT NULL, name TEXT NOT NULL,
    arguments TEXT NOT NULL, at INTEGER, PRIMARY KEY (agent_id, entry, call_id)) WITHOUT ROWID`;

function dropToolCallRowids(sql: Sql): void {
  const [table] = sql
    .exec<{ sql: string }>(
      "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'tool_calls'",
    )
    .toArray();
  if (table === undefined || table.sql.includes("WITHOUT ROWID")) {
    return;
  }
  sql.exec("DROP VIEW IF EXISTS feedback");
  sql.exec(TOOL_CALLS("tool_calls_by_call"));
  sql.exec(
    `INSERT INTO tool_calls_by_call (agent_id, entry, call_id, name, arguments, at)
     SELECT agent_id, entry, call_id, name, arguments, at FROM tool_calls ORDER BY agent_id, entry, call_id`,
  );
  sql.exec("DROP TABLE tool_calls");
  sql.exec("ALTER TABLE tool_calls_by_call RENAME TO tool_calls");
  sql.exec("CREATE INDEX tool_calls_call ON tool_calls (agent_id, call_id)");
  sql.exec("ANALYZE tool_calls");
}

function uncompress(sql: Sql): void {
  const [cursor] = sql
    .exec<{ name: string }>(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'compression'",
    )
    .toArray();
  if (cursor === undefined) {
    return;
  }
  sql.exec(
    `UPDATE messages SET text_gz = NULL, text = ${keptSql(
      "text",
      `CAST(substr(text, ${KEPT_HEAD_CHARS + 4}, instr(substr(text, ${KEPT_HEAD_CHARS + 4}), ' ') - 1) AS INTEGER)`,
    )} WHERE at <= (SELECT through_at FROM compression) AND text_gz IS NOT NULL`,
  );
  sql.exec("DROP TABLE compression");
}

function viewToTable(sql: Sql): boolean {
  const [turns] = sql
    .exec<{ type: string }>("SELECT type FROM sqlite_master WHERE name = 'turns'")
    .toArray();
  if (turns?.type === "view") {
    sql.exec("DROP VIEW turns");
  }
  return turns?.type !== "table";
}

const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS agents (
    agent_id TEXT PRIMARY KEY, name TEXT NOT NULL, task TEXT NOT NULL, model TEXT NOT NULL, status TEXT NOT NULL,
    parent_id TEXT, project TEXT, repo TEXT, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,
    archived_at INTEGER, cost REAL NOT NULL, target TEXT, sandbox INTEGER)`,
  `CREATE TABLE IF NOT EXISTS messages (
    agent_id TEXT NOT NULL, entry INTEGER NOT NULL, seq INTEGER NOT NULL, kind TEXT NOT NULL, at INTEGER,
    role TEXT NOT NULL, source TEXT, author TEXT, model TEXT, text TEXT NOT NULL,
    input_tokens INTEGER, output_tokens INTEGER, cache_read_tokens INTEGER, cache_write_tokens INTEGER, cost REAL,
    stop_reason TEXT, error TEXT, tool_call_id TEXT, tool_name TEXT, is_error INTEGER, duration_ms INTEGER,
    PRIMARY KEY (agent_id, entry, seq))`,
  "CREATE INDEX IF NOT EXISTS messages_at ON messages (at)",
  "CREATE INDEX IF NOT EXISTS messages_agent_at ON messages (agent_id, at)",
  "CREATE INDEX IF NOT EXISTS messages_user ON messages (at) WHERE role = 'user'",
  `CREATE INDEX IF NOT EXISTS messages_call ON messages (agent_id, tool_call_id)
    WHERE tool_call_id IS NOT NULL`,
  TOOL_CALLS("tool_calls"),
  "CREATE INDEX IF NOT EXISTS tool_calls_call ON tool_calls (agent_id, call_id)",
  `CREATE TABLE IF NOT EXISTS feedback_results (
    agent_id TEXT NOT NULL, entry INTEGER NOT NULL, seq INTEGER NOT NULL, details TEXT NOT NULL,
    PRIMARY KEY (agent_id, entry, seq))`,
  `CREATE VIEW IF NOT EXISTS feedback AS
    SELECT r.agent_id, r.entry, r.tool_call_id AS call_id, r.at,
      COALESCE(json_extract(p.details, '$.kind'), 'snag') AS kind,
      json_extract(p.details, '$.surface') AS surface, json_extract(p.details, '$.note') AS note,
      json_extract(p.details, '$.wanted') AS wanted, json_extract(p.details, '$.context') AS context, a.repo,
      json_extract(p.details, '$.target') AS target, json_extract(p.details, '$.revision') AS revision,
      m.model, json_extract(p.details, '$.thinking') AS thinking, json_extract(p.details, '$.speed') AS speed,
      m.input_tokens + m.cache_read_tokens + m.cache_write_tokens + m.output_tokens AS context_tokens,
      json_extract(p.details, '$.contextWindow') AS context_window
    FROM feedback_results p JOIN messages r USING (agent_id, entry, seq)
    JOIN agents a USING (agent_id)
    LEFT JOIN messages m ON m.agent_id = r.agent_id AND m.role = 'assistant' AND m.entry = (
      SELECT MAX(c.entry) FROM tool_calls c WHERE c.agent_id = r.agent_id AND c.entry < r.entry
        AND c.call_id = r.tool_call_id AND c.name IN ('${FEEDBACK_TOOLS.join("', '")}'))`,
  `CREATE TABLE IF NOT EXISTS turns (
    agent_id TEXT NOT NULL, first_entry INTEGER NOT NULL, next_entry INTEGER, source TEXT, author TEXT,
    started_at INTEGER, ended_at INTEGER, seconds REAL, model_calls INTEGER NOT NULL, tool_results INTEGER NOT NULL,
    cost REAL NOT NULL, PRIMARY KEY (agent_id, first_entry)) WITHOUT ROWID`,
  `CREATE TABLE IF NOT EXISTS sandbox_events (
    agent_id TEXT NOT NULL, at INTEGER NOT NULL, event TEXT NOT NULL, instance TEXT NOT NULL, details TEXT NOT NULL)`,
  "CREATE INDEX IF NOT EXISTS sandbox_events_at ON sandbox_events (at)",
  "CREATE INDEX IF NOT EXISTS e2b_at ON sandbox_events (at) WHERE instance = 'e2b' AND event IN ('usage', 'stopped')",
  // Cloudflare bills each row and index entry written, so we store and index batches rather than events.
  `CREATE TABLE IF NOT EXISTS app_batches (
    id INTEGER PRIMARY KEY, received_at INTEGER NOT NULL, visit TEXT NOT NULL, n INTEGER NOT NULL,
    device TEXT NOT NULL, build TEXT NOT NULL, release TEXT NOT NULL, events TEXT NOT NULL)`,
  "CREATE INDEX IF NOT EXISTS app_batches_visit ON app_batches (visit, n)",
  "CREATE INDEX IF NOT EXISTS app_batches_received ON app_batches (received_at)",
  `CREATE VIEW IF NOT EXISTS app_events AS
    SELECT json_extract(e.value, '$[0]') AS at, json_extract(e.value, '$[1]') AS kind,
      json_extract(e.value, '$[2]') AS path, json_extract(e.value, '$[3]') AS details,
      b.visit, b.device, b.build, b.release, b.received_at
    FROM app_batches b JOIN json_each(b.events) e`,
  `CREATE TABLE IF NOT EXISTS starting_contexts (
    agent_id TEXT PRIMARY KEY, at INTEGER NOT NULL, model TEXT NOT NULL, measured INTEGER, counted TEXT NOT NULL,
    pictures INTEGER NOT NULL, parts TEXT NOT NULL) WITHOUT ROWID`,
  `CREATE VIEW IF NOT EXISTS context_parts AS
    SELECT s.agent_id, s.at, s.model, json_extract(p.value, '$.kind') AS kind,
      json_extract(p.value, '$.name') AS name, json_extract(p.value, '$.chars') AS chars,
      json_extract(p.value, '$.tokens') AS tokens,
      COALESCE(json_extract(p.value, '$.byDifference'), 0) AS by_difference, s.measured
    FROM starting_contexts s JOIN json_each(s.parts) p`,
  `CREATE TABLE IF NOT EXISTS sync (
    agent_id TEXT PRIMARY KEY, through INTEGER NOT NULL, synced_at INTEGER NOT NULL, turns_through INTEGER,
    decisions_through INTEGER)`,
  "CREATE TABLE IF NOT EXISTS trimmed (through_at INTEGER NOT NULL, through_rowid INTEGER NOT NULL)",
];

const EXPORT_KEYS = new Map<string, ReadonlyArray<string>>([
  ["agents", ["rowid"]],
  ["messages", ["rowid"]],
  ["tool_calls", ["agent_id", "entry", "call_id"]],
  ["feedback_results", ["agent_id", "entry", "seq"]],
  ["turns", ["agent_id", "first_entry"]],
  ["decisions", ["id"]],
  ["sandbox_events", ["rowid"]],
  ["starting_contexts", ["agent_id"]],
  ["app_batches", ["id"]],
]);

export function trimBefore(now: number): number {
  return now - WHOLE_FOR_MS;
}

export function archiveBefore(now: number, bytes: number): number {
  return bytes > HOT_CAP_BYTES ? now : now - HOT_FOR_MS;
}

export const monthOf = (at: number) => new Date(at).toISOString().slice(0, 7);

export type ArchiveBatch = {
  month: string;
  first: { at: number; rowid: number };
  messages: ExportPage;
  rowids: Array<number>;
  toolCalls: ExportPage;
};

export type TextRef = { agentId: string; entry: number; seq: number };

const NOTE = (length: string, agentId: string, entry: string, seq: string) =>
  `\n… [${length} characters in all; the whole text is in the transcript of agent ${agentId}, entry ${entry}, message ${seq}] …\n`;

export function keptOf(whole: string, { agentId, entry, seq }: TextRef): string {
  // SQLite length and substr count code points, not UTF-16 units.
  const points = Array.from(whole);
  return `${points.slice(0, KEPT_HEAD_CHARS).join("")}${NOTE(String(points.length), agentId, String(entry), String(seq))}${points.slice(-KEPT_TAIL_CHARS).join("")}`;
}

const keptSql = (whole: string, length: string) => {
  const note = NOTE("\u0000", "\u0001", "\u0002", "\u0003")
    .replaceAll("'", "''")
    .replace("\u0000", `' || ${length} || '`)
    .replace("\u0001", "' || agent_id || '")
    .replace("\u0002", "' || entry || '")
    .replace("\u0003", "' || seq || '")
    .replaceAll("\n", "' || char(10) || '");
  return `substr(${whole}, 1, ${KEPT_HEAD_CHARS}) || '${note}' || substr(${whole}, -${KEPT_TAIL_CHARS})`;
};

const KEPT_NOTE =
  /\n… \[(\d+) characters in all; the whole text is in the transcript of agent ([0-9A-Za-z-]+), entry (\d+), message (\d+)\] …\n/;

export function refIn(cell: string): TextRef | undefined {
  const found = KEPT_NOTE.exec(cell);
  return found?.[2] === undefined
    ? undefined
    : { agentId: found[2], entry: Number(found[3]), seq: Number(found[4]) };
}

export type SqlValue = SqlStorageValue;

const charsOfBytes = (value: SqlValue) =>
  typeof value === "object" && value !== null ? value.byteLength : 8;

export type DueBatch = { due: Array<number>; through: { at: number; rowid: number } | undefined };

export type ExportPage = {
  columns: Array<string>;
  rows: Array<Array<SqlValue>>;
  after: Array<SqlValue> | undefined;
};

export type IdleAgent = { agentId: string; usd: number; why: "programs" | "busy" };

export type CostActivity = Array<{ day: string; agentHours: number; idle: Array<IdleAgent> }>;

// agent-default (not a user rule): 2027-01-02 — how far back a sandbox's spell is looked for, so that its first day in
// a window counts only what it cost that day.
const IDLE_SPELL_REACH_MS = 3 * 86_400_000;

export class SessionStore {
  readonly #sql: Sql;
  readonly decisions: DecisionStore;
  readonly #pending = new Map<string, { through: number; busy: boolean; updatedAt: number }>();

  constructor(sql: Sql) {
    this.#sql = sql;
    renamePapercuts(sql);
    dropToolCallRowids(sql);
    const fillTurns = viewToTable(sql);
    for (const statement of SCHEMA) {
      sql.exec(statement);
    }
    uncompress(sql);
    sql.exec(
      `INSERT INTO trimmed (through_at, through_rowid)
       SELECT ?, 0 WHERE NOT EXISTS (SELECT 1 FROM trimmed)`,
      Number.MIN_SAFE_INTEGER,
    );
    const synced = sql.exec<{ name: string }>("PRAGMA table_info(sync)").toArray();
    if (!synced.some(({ name }) => name === "turns_through")) {
      sql.exec("ALTER TABLE sync ADD COLUMN turns_through INTEGER");
    }
    if (!synced.some(({ name }) => name === "decisions_through")) {
      sql.exec("ALTER TABLE sync ADD COLUMN decisions_through INTEGER");
    }
    this.decisions = new DecisionStore(sql);
    if (fillTurns) {
      sql.exec(turnsOf(""));
      sql.exec("UPDATE sync SET turns_through = through");
    }
    for (const { agent_id: agentId } of sql
      .exec<{ agent_id: string }>("SELECT agent_id FROM sync WHERE turns_through IS NOT through")
      .toArray()) {
      this.#recountTurns(agentId, Number.MIN_SAFE_INTEGER);
      sql.exec("UPDATE sync SET turns_through = through WHERE agent_id = ?", agentId);
    }
    const columns = sql.exec<{ name: string }>("PRAGMA table_info(agents)").toArray();
    if (!columns.some(({ name }) => name === "target")) {
      sql.exec("ALTER TABLE agents ADD COLUMN target TEXT");
    }
    if (!columns.some(({ name }) => name === "sandbox")) {
      sql.exec("ALTER TABLE agents ADD COLUMN sandbox INTEGER");
    }
  }

  optimize(): void {
    // SQLite's 0x10000 includes tables this connection has not queried yet; 0x02 refreshes missing or stale statistics.
    this.#sql.exec("PRAGMA optimize(0x10002)").toArray();
  }

  ownsAgent(agentId: string): boolean {
    return (
      this.#sql
        .exec<{ ok: number }>("SELECT 1 AS ok FROM agents WHERE agent_id = ? LIMIT 1", agentId)
        .toArray().length > 0
    );
  }

  keepStartingContext(
    agentId: string,
    { at, model, measured, counted, pictures, parts }: StartingContext,
  ): void {
    this.#sql.exec(
      "INSERT OR REPLACE INTO starting_contexts VALUES (?, ?, ?, ?, ?, ?, ?)",
      agentId,
      at,
      model,
      measured ?? null,
      counted,
      pictures,
      JSON.stringify(parts),
    );
  }

  addSandboxEvent(
    agentId: string,
    at: number,
    { event, instance, ...details }: SandboxEvent,
  ): void {
    this.#sql.exec(
      "INSERT INTO sandbox_events (agent_id, at, event, instance, details) VALUES (?, ?, ?, ?, ?)",
      agentId,
      at,
      event.replace(/^sandbox_/, ""),
      instance,
      JSON.stringify(details),
    );
  }

  trialMetrics(from: number, to: number, agentIds?: Array<string>): TrialMetrics {
    agentIds ??= this.#sql
      .exec<{ agent_id: string }>(
        `SELECT agent_id FROM turns WHERE started_at < ?2 AND ended_at > ?1
       UNION SELECT agent_id FROM sandbox_events WHERE at >= ?1 AND at < ?2`,
        from,
        to,
      )
      .toArray()
      .map(({ agent_id }) => agent_id);
    const carry = new Map<string, TrialEvent["provider"]>();
    const active = new Map(agentIds.map((id) => [id, 0]));
    const events: TrialMetrics["events"] = [];
    const tests: TrialMetrics["tests"] = [];
    const args = [JSON.stringify(agentIds), from, to];
    const turns = this.#sql.exec<{ agentId: string; start: number; end: number }>(
      `SELECT agent_id AS agentId, MAX(started_at, ?2) AS start, MIN(ended_at, ?3) AS end
       FROM turns WHERE agent_id IN (SELECT value FROM json_each(?1)) AND ended_at > ?2 AND started_at < ?3
       ORDER BY agent_id, started_at`,
      ...args,
    );
    let last: string | undefined;
    let through = from;
    for (const { agentId, start, end } of turns) {
      if (last !== agentId) {
        through = from;
        last = agentId;
      }
      active.set(agentId, (active.get(agentId) ?? 0) + Math.max(0, end - Math.max(start, through)));
      through = Math.max(through, end);
    }

    const started = new Set<string>();
    const e2b = new Map<string, string>();
    const history = this.#sql.exec<{
      agentId: string;
      at: number;
      event: string;
      instance: string;
      details: string;
    }>(
      `SELECT agent_id AS agentId, at, event, instance, details FROM sandbox_events
       WHERE at < ?2 AND agent_id IN (SELECT value FROM json_each(?1))
       ORDER BY at, rowid`,
      JSON.stringify(agentIds),
      to,
    );
    for (const { agentId, at, event, instance, details } of history) {
      const first = !started.has(agentId);
      if (event === "started") {
        started.add(agentId);
      }
      const data: unknown = JSON.parse(details);
      if (!isJsonObject(data)) {
        continue;
      }
      const {
        provider = instance,
        startedAt,
        totalMs,
        from: origin,
        stage,
        feature,
        machineId,
      } = data;
      if (provider === "e2b" && typeof machineId === "string") {
        e2b.set(machineId, agentId);
      }
      const actual = provider === "e2b" || provider === "sailbox" ? provider : "cloudflare";
      if (at < from) {
        if (event === "started") {
          carry.set(agentId, actual);
        } else if (event === "stopped") {
          carry.delete(agentId);
        }
        continue;
      }
      events.push({
        agentId,
        at,
        event,
        provider: actual,
        ...(event === "started" && { first }),
        ...(typeof startedAt === "number" && { startedAt }),
        ...(typeof totalMs === "number" && { totalMs }),
        ...(typeof origin === "string" && { from: origin }),
        ...(typeof stage === "string" && { stage }),
        ...(event === "fallback" && typeof feature === "string" && { feature }),
        ...(typeof machineId === "string" && { machineId }),
      });
    }

    const calls = this.#sql.exec<{
      agentId: string;
      at: number;
      command: string | null;
      ms: number;
      failed: number;
    }>(
      `SELECT m.agent_id AS agentId, m.at, m.duration_ms AS ms, m.is_error AS failed,
        CASE WHEN json_valid(c.arguments) THEN json_extract(c.arguments, '$.command') END AS command
       FROM messages m JOIN tool_calls c ON c.agent_id = m.agent_id AND c.call_id = m.tool_call_id
         AND c.entry = (SELECT MAX(entry) FROM tool_calls WHERE agent_id = m.agent_id
           AND call_id = m.tool_call_id AND entry < m.entry AND name = 'bash')
       WHERE m.agent_id IN (SELECT value FROM json_each(?1)) AND m.at >= ?2 AND m.at < ?3
         AND m.role = 'tool_result' AND m.tool_name = 'bash' AND m.duration_ms IS NOT NULL
       ORDER BY m.at`,
      ...args,
    );
    for (const row of calls) {
      const command = typeof row.command === "string" ? foregroundTest(row.command) : undefined;
      if (command !== undefined) {
        tests.push({ ...row, command, failed: Boolean(row.failed) });
      }
    }
    return {
      carryIn: Array.from(carry, ([agentId, provider]) => ({ agentId, provider })),
      e2bIds: Array.from(e2b, ([machineId, agentId]) => ({ agentId, machineId })),
      active: Array.from(active, ([agentId, activeMs]) => ({ agentId, activeMs })),
      events,
      tests,
    };
  }

  e2bCosts(month: string) {
    const months = this.#sql
      .exec<{ month: string }>(
        `WITH RECURSIVE starts(at) AS (
           SELECT MIN(at) FROM sandbox_events WHERE instance = 'e2b' AND event IN ('usage', 'stopped')
           UNION ALL
           SELECT (SELECT MIN(at) FROM sandbox_events WHERE instance = 'e2b' AND event IN ('usage', 'stopped')
             AND at >= unixepoch(starts.at / 1000, 'unixepoch', 'start of month', '+1 month') * 1000)
           FROM starts WHERE at IS NOT NULL
         ) SELECT strftime('%Y-%m', at / 1000, 'unixepoch') AS month FROM starts WHERE at IS NOT NULL`,
      )
      .toArray()
      .map(({ month: found }) => found);
    const rows = this.#sql
      .exec<{ day: string; agentId: string; cost: number }>(
        `WITH daily AS (
         SELECT agent_id AS agentId, json_extract(details, '$.startedAt') AS start,
           date(at / 1000, 'unixepoch') AS day, MAX(json_extract(details, '$.allocationUsd')) AS amount
         FROM sandbox_events
         WHERE instance = 'e2b' AND event IN ('usage', 'stopped') AND start IS NOT NULL
           AND at < unixepoch(?1, '+1 month') * 1000 AND at >= (
             SELECT MIN(json_extract(details, '$.startedAt')) FROM sandbox_events
             WHERE instance = 'e2b' AND event IN ('usage', 'stopped')
               AND at >= unixepoch(?1) * 1000 AND at < unixepoch(?1, '+1 month') * 1000
           )
         GROUP BY agentId, start, day
       ), increases AS (
         SELECT agentId, day, amount - COALESCE(MAX(amount) OVER (
           PARTITION BY agentId, start ORDER BY day ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING
         ), 0) AS increase FROM daily
       )
       SELECT day, agentId, SUM(increase) AS cost FROM increases
       WHERE day >= ?1 AND increase > 0 GROUP BY day, agentId ORDER BY day, agentId`,
        `${month}-01`,
      )
      .toArray();
    return { months, rows };
  }

  /** Each day from `from` to `to` (UTC): the hours in which each agent did anything, summed, and what sandboxes cost
   * while up with nothing running and no turn of their agent, by agent. */
  costActivity(from: string, to: string): CostActivity {
    const start = Date.parse(`${from}T00:00:00Z`);
    const end = Date.parse(`${to}T00:00:00Z`) + 86_400_000;
    const hours = this.#sql
      .exec<{ day: string; hours: number }>(
        `SELECT day, COUNT(*) AS hours FROM (
           SELECT DISTINCT agent_id, at / 3600000 AS hour, date(at / 1000, 'unixepoch') AS day
           FROM messages WHERE at >= ? AND at < ?
         ) GROUP BY day ORDER BY day`,
        start,
        end,
      )
      .toArray();
    // A spell of a sandbox that began before `from` counts from what it had cost by then.
    const idle = this.#sql
      .exec<{ day: string; agentId: string; usd: number; programs: number; busy: number }>(
        `WITH daily AS (
           SELECT agent_id AS agentId, json_extract(details, '$.startedAt') AS start,
             date(at / 1000, 'unixepoch') AS day,
             MAX(json_extract(details, '$.idleUsd')) AS amount,
             MAX(json_extract(details, '$.idleMs.programs')) AS programs,
             MAX(json_extract(details, '$.idleMs.busy')) AS busy
           FROM sandbox_events
           WHERE event IN ('usage', 'stopped') AND at >= ? AND at < ?
             AND json_extract(details, '$.idleUsd') IS NOT NULL
           GROUP BY agentId, start, day
         ), increases AS (
           SELECT agentId, day,
             amount - COALESCE(MAX(amount) OVER earlier, 0) AS usd,
             programs - COALESCE(MAX(programs) OVER earlier, 0) AS programs,
             busy - COALESCE(MAX(busy) OVER earlier, 0) AS busy
           FROM daily
           WINDOW earlier AS (PARTITION BY agentId, start ORDER BY day
             ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING)
         )
         SELECT day, agentId, SUM(usd) AS usd, SUM(programs) AS programs, SUM(busy) AS busy
         FROM increases WHERE day >= ? AND usd > 0 GROUP BY day, agentId ORDER BY day, usd DESC`,
        start - IDLE_SPELL_REACH_MS,
        end,
        from,
      )
      .toArray();
    const idleByDay = Map.groupBy(idle, ({ day }) => day);
    const days = new Set([...hours.map(({ day }) => day), ...idleByDay.keys()]);
    return [...days].toSorted().map((day) => ({
      day,
      agentHours: hours.find((one) => one.day === day)?.hours ?? 0,
      idle: (idleByDay.get(day) ?? []).map(({ agentId, usd, programs, busy }) => ({
        agentId,
        usd,
        why: busy > programs ? "busy" : "programs",
      })),
    }));
  }

  addAppBatch({ visit, n, device, build, events }: AppBatch, release: string, now: number): void {
    this.#sql.exec(
      `INSERT INTO app_batches (received_at, visit, n, device, build, release, events)
       SELECT ?, ?, ?, ?, ?, ?, ? WHERE NOT EXISTS (
         SELECT 1 FROM app_batches WHERE visit = ? AND n = ?)`,
      now,
      visit,
      n,
      device,
      build,
      release,
      JSON.stringify(events),
      visit,
      n,
    );
    this.#sql.exec(
      `DELETE FROM app_batches WHERE received_at < ? AND id IN (SELECT id FROM app_batches ORDER BY id LIMIT ?)`,
      now - APP_BATCHES_MS,
      APP_BATCHES_FORGOTTEN,
    );
  }

  pageUse(window: UseWindow): string {
    const use = new PageUse(window);
    let visit: VisitEvents & { events: Array<AppEvent> } = { visit: "", device: "", events: [] };
    let skipVisit = false;
    for (const row of this.#sql.exec<{
      visit: string;
      n: number;
      device: string;
      events: string;
    }>(
      "SELECT visit, n, device, events FROM app_batches WHERE received_at >= ? ORDER BY visit, n",
      window.from,
    )) {
      if (row.visit !== visit.visit) {
        if (!skipVisit) {
          use.addVisit(visit);
        }
        visit = { visit: row.visit, device: row.device, events: [] };
        skipVisit =
          row.n === 0
            ? !row.events.includes('"names":true')
            : this.#sql
                .exec(
                  "SELECT 1 FROM app_batches WHERE visit = ? AND n = 0 AND events NOT LIKE '%\"names\":true%' LIMIT 1",
                  row.visit,
                )
                .toArray().length > 0;
      }
      if (!skipVisit) {
        visit.events.push(...readAppEvents(row.events));
      }
    }
    if (!skipVisit) {
      use.addVisit(visit);
    }
    return use.text();
  }

  // Only the agents that changed, as every query copies first and Cloudflare bills each row written.
  setAgents(records: ReadonlyArray<SessionAgent>): void {
    for (const agent of records) {
      this.#sql.exec(
        `INSERT INTO agents (agent_id, name, task, model, status, parent_id, project, repo, created_at, updated_at,
           archived_at, cost, target, sandbox) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (agent_id) DO UPDATE SET name = excluded.name, task = excluded.task, model = excluded.model,
           status = excluded.status, parent_id = excluded.parent_id, project = excluded.project, repo = excluded.repo,
           updated_at = excluded.updated_at, archived_at = excluded.archived_at, cost = excluded.cost,
           target = excluded.target, sandbox = excluded.sandbox
         WHERE agents.name IS NOT excluded.name OR agents.task IS NOT excluded.task OR
           agents.model IS NOT excluded.model OR agents.status IS NOT excluded.status OR
           agents.parent_id IS NOT excluded.parent_id OR agents.project IS NOT excluded.project OR
           agents.repo IS NOT excluded.repo OR agents.updated_at IS NOT excluded.updated_at OR
           agents.archived_at IS NOT excluded.archived_at OR agents.cost IS NOT excluded.cost OR
           agents.target IS NOT excluded.target OR agents.sandbox IS NOT excluded.sandbox`,
        agent.id,
        agent.name,
        agent.task,
        agent.model,
        agent.status,
        agent.parentId ?? null,
        agent.project?.name ?? null,
        agent.repo ?? null,
        agent.createdAt,
        agent.updatedAt,
        agent.archivedAt ?? null,
        agent.usageCost,
        agent.target ?? "sandbox",
        Number(agent.sandbox),
      );
    }
  }

  behind(
    records: ReadonlyArray<SessionAgent>,
    full = true,
  ): Array<{ id: string; through: number }> {
    if (full) {
      this.#pending.clear();
    }
    if (records.length > 0) {
      const synced = new Map(
        this.#sql
          .exec<{ agent_id: string; through: number; synced_at: number }>(
            `SELECT agent_id, through, synced_at FROM sync ${full ? "" : "WHERE agent_id IN (SELECT value FROM json_each(?))"}`,
            ...(full ? [] : [JSON.stringify(records.map(({ id }) => id))]),
          )
          .toArray()
          .map((row) => [row.agent_id, row]),
      );
      for (const { id, updatedAt, status } of records) {
        const busy = isAgentBusy(status);
        const row = synced.get(id);
        if (row === undefined || row.synced_at <= updatedAt || busy || this.#pending.has(id)) {
          this.#pending.set(id, { through: row?.through ?? -1, busy, updatedAt });
        }
      }
    }
    return Array.from(this.#pending, ([id, { through }]) => ({ id, through }));
  }

  add(agentId: string, page: SessionPage, now: number): void {
    const [last] = this.#sql
      .exec<{ entry: number | null }>(
        "SELECT MAX(entry) AS entry FROM messages WHERE agent_id = ?",
        agentId,
      )
      .toArray();
    const added: Array<MessageRow> = [];
    for (const row of page.messages) {
      const { rowsWritten } = this.#sql.exec(
        `INSERT OR IGNORE INTO messages (agent_id, entry, seq, kind, at, role, source, author, model, text, input_tokens,
           output_tokens, cache_read_tokens, cache_write_tokens, cost, stop_reason, error, tool_call_id, tool_name,
           is_error, duration_ms) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        agentId,
        row.entry,
        row.seq,
        row.kind,
        row.at,
        row.role,
        row.source,
        row.author,
        row.model,
        row.text,
        row.inputTokens,
        row.outputTokens,
        row.cacheReadTokens,
        row.cacheWriteTokens,
        row.cost,
        row.stopReason,
        row.error,
        row.toolCallId,
        row.toolName,
        row.isError,
        row.durationMs,
      );
      if (rowsWritten > 0) {
        added.push(row);
      }
      if (row.feedback !== undefined) {
        this.#sql.exec(
          "INSERT OR IGNORE INTO feedback_results (agent_id, entry, seq, details) VALUES (?, ?, ?, ?)",
          agentId,
          row.entry,
          row.seq,
          row.feedback,
        );
      }
    }
    for (const call of page.toolCalls) {
      this.#sql.exec(
        "INSERT OR IGNORE INTO tool_calls (agent_id, entry, call_id, name, arguments, at) VALUES (?, ?, ?, ?, ?, ?)",
        agentId,
        call.entry,
        call.callId,
        call.name,
        call.arguments,
        call.at,
      );
    }
    this.#addTurns(agentId, added, last?.entry ?? null);
    const pending = this.#pending.get(agentId);
    const complete = page.complete !== false && pending?.busy !== true;
    if (!complete && pending?.through === page.through) {
      if (added.length > 0) {
        this.takeDecisions(agentId);
      }
      return;
    }
    this.#sql.exec(
      `INSERT INTO sync (agent_id, through, synced_at, turns_through) VALUES (?1, ?2, ?3, ?2)
       ON CONFLICT (agent_id) DO UPDATE SET through = MAX(through, excluded.through), synced_at = excluded.synced_at,
         turns_through = MAX(through, excluded.through)`,
      agentId,
      page.through,
      complete ? now : 0,
    );
    if (added.length > 0) {
      this.takeDecisions(agentId);
    }
    if (pending !== undefined) {
      if (complete && pending.updatedAt < now) {
        this.#pending.delete(agentId);
      } else {
        pending.through = page.through;
      }
    }
  }

  /** Adds what an agent's copied transcript says of decisions since the last time. */
  takeDecisions(agentId: string): void {
    const [seen] = this.#sql
      .exec<{ through: number | null }>(
        "SELECT decisions_through AS through FROM sync WHERE agent_id = ?",
        agentId,
      )
      .toArray();
    if (seen === undefined) {
      return;
    }
    const through = this.decisions.add(agentId, seen.through);
    this.#sql.exec(
      "UPDATE sync SET decisions_through = ?1 WHERE agent_id = ?2 AND decisions_through IS NOT ?1",
      through ?? 0,
      agentId,
    );
  }

  /** Agents whose transcripts were copied before decisions were kept. */
  withoutDecisions(limit: number): Array<string> {
    return this.#sql
      .exec<{ agentId: string }>(
        "SELECT agent_id AS agentId FROM sync WHERE decisions_through IS NULL LIMIT ?",
        limit,
      )
      .toArray()
      .map(({ agentId }) => agentId);
  }

  dueForTrim(before: number, maxRows: number): DueBatch {
    const [from] = this.#sql
      .exec<{ at: number; rowid: number }>(
        "SELECT through_at AS at, through_rowid AS rowid FROM trimmed",
      )
      .toArray();
    const due: Array<number> = [];
    let through: { at: number; rowid: number } | undefined;
    for (const row of this.#sql.exec<{ rowid: number; at: number; long: number }>(
      `SELECT rowid, at, role = 'tool_result' AND length(text) > ? AS long
       FROM messages WHERE at < ? AND (at, rowid) > (?, ?) ORDER BY at, rowid LIMIT ?`,
      TRIM_FROM_CHARS,
      before,
      from?.at ?? Number.MIN_SAFE_INTEGER,
      from?.rowid ?? 0,
      LOOK_ROWS,
    )) {
      through = { at: row.at, rowid: row.rowid };
      if (row.long === 1) {
        due.push(row.rowid);
        if (due.length >= maxRows) {
          break;
        }
      }
    }
    return { due, through };
  }

  trim(rowids: ReadonlyArray<number>, through: { at: number; rowid: number }): void {
    for (let at = 0; at < rowids.length; at += 500) {
      this.#sql.exec(
        `UPDATE messages SET text = ${keptSql("text", "length(text)")}
         WHERE rowid IN (SELECT value FROM json_each(?)) AND length(text) > ?`,
        JSON.stringify(rowids.slice(at, at + 500)),
        TRIM_FROM_CHARS,
      );
    }
    this.#sql.exec(
      "UPDATE trimmed SET through_at = ?, through_rowid = ?",
      through.at,
      through.rowid,
    );
  }

  dueForArchive(before: number, maxChars: number): ArchiveBatch | undefined {
    const columns = this.#columnsOf("messages");
    const rows: Array<Array<SqlValue>> = [];
    const rowids: Array<number> = [];
    const calls: Array<{ agentId: string; entry: number }> = [];
    let month: string | undefined;
    let first: { at: number; rowid: number } | undefined;
    let chars = 0;
    for (const row of this.#sql.exec<Record<string, SqlValue>>(
      "SELECT rowid AS key_0, * FROM messages WHERE at < ? ORDER BY at, rowid LIMIT ?",
      before,
      LOOK_ROWS,
    )) {
      const at = Number(row["at"]);
      const rowid = Number(row["key_0"]);
      if (month === undefined) {
        month = monthOf(at);
        first = { at, rowid };
      } else if (monthOf(at) !== month) {
        break;
      }
      rows.push(columns.map((column) => row[column] ?? null));
      rowids.push(rowid);
      if (row["role"] === "assistant") {
        calls.push({ agentId: String(row["agent_id"]), entry: Number(row["entry"]) });
      }
      for (const value of Object.values(row)) {
        chars += typeof value === "string" ? value.length : charsOfBytes(value);
      }
      if (chars >= maxChars) {
        break;
      }
    }
    if (month === undefined || first === undefined) {
      return undefined;
    }
    const callColumns = this.#columnsOf("tool_calls");
    const entriesByAgent = new Map<string, Array<number>>();
    for (const { agentId, entry } of calls) {
      let list = entriesByAgent.get(agentId);
      if (list === undefined) {
        list = [];
        entriesByAgent.set(agentId, list);
      }
      list.push(entry);
    }
    const callRows: Array<Array<SqlValue>> = [];
    for (const [agentId, entries] of entriesByAgent) {
      for (let at = 0; at < entries.length; at += 500) {
        for (const row of this.#sql
          .exec<Record<string, SqlValue>>(
            "SELECT * FROM tool_calls WHERE agent_id = ? AND entry IN (SELECT value FROM json_each(?))",
            agentId,
            JSON.stringify(entries.slice(at, at + 500)),
          )
          .toArray()) {
          callRows.push(callColumns.map((column) => row[column] ?? null));
        }
      }
    }
    return {
      month,
      first,
      messages: { columns, rows, after: undefined },
      rowids,
      toolCalls: { columns: callColumns, rows: callRows, after: undefined },
    };
  }

  forgetArchived(batch: ArchiveBatch): void {
    const agent = batch.toolCalls.columns.indexOf("agent_id");
    const entry = batch.toolCalls.columns.indexOf("entry");
    const call = batch.toolCalls.columns.indexOf("call_id");
    for (const row of batch.toolCalls.rows) {
      this.#sql.exec(
        "DELETE FROM tool_calls WHERE agent_id = ? AND entry = ? AND call_id = ?",
        row[agent] ?? null,
        row[entry] ?? null,
        row[call] ?? null,
      );
    }
    for (let at = 0; at < batch.rowids.length; at += 500) {
      this.#sql.exec(
        "DELETE FROM messages WHERE rowid IN (SELECT value FROM json_each(?))",
        JSON.stringify(batch.rowids.slice(at, at + 500)),
      );
    }
  }

  #columnsOf(table: string): Array<string> {
    return this.#sql
      .exec<{ name: string }>(`PRAGMA table_info(${table})`)
      .toArray()
      .map(({ name }) => name);
  }

  exportSchema(): Array<{ type: string; name: string; sql: string }> {
    return this.#sql
      .exec<{ type: string; name: string; table: string; sql: string }>(
        `SELECT type, name, tbl_name AS "table", sql FROM sqlite_master WHERE sql IS NOT NULL
         ORDER BY type != 'table', type = 'view', rowid`,
      )
      .toArray()
      .filter(({ type, table }) =>
        type === "view" ? !table.startsWith("_cf_") : EXPORT_KEYS.has(table),
      )
      .map(({ type, name, sql }) => ({ type, name, sql }));
  }

  exportPage(
    table: string,
    after: ReadonlyArray<SqlValue> | undefined,
    maxChars: number,
  ): ExportPage {
    const keys = EXPORT_KEYS.get(table);
    if (keys === undefined) {
      throw new Error(`An export does not copy ${table}`);
    }
    const named = keys.map((key, at) => `${key} AS key_${at}`).join(", ");
    const order = keys.join(", ");
    const where =
      after === undefined ? "" : `WHERE (${order}) > (${keys.map(() => "?").join(", ")})`;
    const columns = this.#sql
      .exec<{ name: string }>(`PRAGMA table_info(${table})`)
      .toArray()
      .map(({ name }) => name);
    const rows: Array<Array<SqlValue>> = [];
    let last: Array<SqlValue> | undefined;
    let chars = 0;
    for (const row of this.#sql.exec<Record<string, SqlValue>>(
      `SELECT ${named}, * FROM ${table} ${where} ORDER BY ${order} LIMIT ?`,
      ...(after ?? []),
      LOOK_ROWS,
    )) {
      rows.push(columns.map((column) => row[column] ?? null));
      last = keys.map((_, at) => row[`key_${at}`] ?? null);
      for (const value of Object.values(row)) {
        chars += typeof value === "string" ? value.length : charsOfBytes(value);
      }
      if (chars >= maxChars) {
        break;
      }
    }
    return { columns, rows, after: rows.length === 0 ? undefined : last };
  }

  #addTurns(agentId: string, added: ReadonlyArray<MessageRow>, last: number | null): void {
    const rows = added.toSorted((a, b) => a.entry - b.entry || a.seq - b.seq);
    const [first] = rows;
    if (first === undefined) {
      return;
    }
    if (last !== null && first.entry <= last) {
      this.#recountTurns(agentId, first.entry);
      return;
    }
    const [open] = this.#sql
      .exec<{
        firstEntry: number;
        startedAt: number | null;
        endedAt: number | null;
        modelCalls: number;
        toolResults: number;
        cost: number;
      }>(
        `SELECT first_entry AS firstEntry, started_at AS startedAt, ended_at AS endedAt, model_calls AS modelCalls,
           tool_results AS toolResults, cost FROM turns WHERE agent_id = ? ORDER BY first_entry DESC LIMIT 1`,
        agentId,
      )
      .toArray();
    let turn: Turn | undefined =
      open === undefined
        ? undefined
        : { ...open, nextEntry: null, source: null, author: null, isNew: false };
    const turns: Array<Turn> = [];
    for (const group of byEntry(rows)) {
      const { entry } = group[0] ?? first;
      const said = group.findLast(({ role }) => role === "user");
      if (said !== undefined) {
        if (turn !== undefined) {
          turns.push({ ...turn, nextEntry: entry });
        }
        turn = {
          firstEntry: entry,
          nextEntry: null,
          source: said.source,
          author: said.author,
          startedAt: said.at,
          endedAt: null,
          modelCalls: 0,
          toolResults: 0,
          cost: 0,
          isNew: true,
        };
      }
      if (turn !== undefined) {
        for (const row of group) {
          turn.endedAt = latest(turn.endedAt, row.at);
          turn.modelCalls += Number(row.role === "assistant");
          turn.toolResults += Number(row.role === "tool_result");
          turn.cost += row.cost ?? 0;
        }
      }
    }
    if (turn !== undefined) {
      turns.push(turn);
    }
    for (const done of turns) {
      const seconds =
        done.endedAt === null || done.startedAt === null
          ? null
          : (done.endedAt - done.startedAt) / 1000;
      if (done.isNew) {
        this.#sql.exec(
          `INSERT INTO turns (agent_id, first_entry, next_entry, source, author, started_at, ended_at, seconds,
             model_calls, tool_results, cost) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          agentId,
          done.firstEntry,
          done.nextEntry,
          done.source,
          done.author,
          done.startedAt,
          done.endedAt,
          seconds,
          done.modelCalls,
          done.toolResults,
          done.cost,
        );
      } else {
        this.#sql.exec(
          `UPDATE turns SET next_entry = ?, ended_at = ?, seconds = ?, model_calls = ?, tool_results = ?, cost = ?
           WHERE agent_id = ? AND first_entry = ?`,
          done.nextEntry,
          done.endedAt,
          seconds,
          done.modelCalls,
          done.toolResults,
          done.cost,
          agentId,
          done.firstEntry,
        );
      }
    }
  }

  #recountTurns(agentId: string, entry: number): void {
    const [held] = this.#sql
      .exec<{ start: number | null }>(
        "SELECT MAX(first_entry) AS start FROM turns WHERE agent_id = ? AND first_entry <= ?",
        agentId,
        entry,
      )
      .toArray();
    const [kept] = this.#sql
      .exec<{ first: number | null; turn: number | null }>(
        `SELECT MIN(entry) AS first, (SELECT MIN(first_entry) FROM turns
           WHERE agent_id = ?1 AND first_entry >= (SELECT MIN(entry) FROM messages WHERE agent_id = ?1)) AS turn
         FROM messages WHERE agent_id = ?1`,
        agentId,
      )
      .toArray();
    if (kept === undefined || kept.first === null) {
      return;
    }
    let start = held?.start ?? entry;
    if (start < kept.first) {
      if (kept.turn === null) {
        return;
      }
      start = kept.turn;
    }
    this.#sql.exec("DELETE FROM turns WHERE agent_id = ? AND first_entry >= ?", agentId, start);
    this.#sql.exec(turnsOf("AND agent_id = ?1 AND entry >= ?2"), agentId, start);
  }
}
