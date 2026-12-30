import type { EntryRecord } from "@earendil-works/pi-durable";
import { checkerOf } from "./answer-check";
import type { AppBatch } from "./app-events";
import { isJsonObject } from "./parse";
import { withoutSender } from "./pi-session/input";
import { isAgentBusy } from "./protocol";
import type { SessionAgent } from "./session-agents";
import type { SandboxEvent } from "./sandbox-usage";
import type { Sql } from "./sql";

// A Durable Object's row holds 2 MB, and a character takes up to 4 bytes.
// agent-default (not a user rule): 2026-12-26 — the longest text or tool input a row of the sessions database keeps.
const MAX_CELL_CHARS = 100_000;

// agent-default (not a user rule): 2026-12-30 — how long what happened in the page is kept.
const APP_BATCHES_MS = 30 * 24 * 60 * 60 * 1000;
const APP_BATCHES_FORGOTTEN = 10;
// agent-default (not a user rule): 2026-12-30 — among how many of the last batches one that is sent again is looked for.
const APP_BATCHES_AGAIN = 100;

/** One message of an agent's transcript: what a person or agent sent, a model's answer, or a tool's result. */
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

/** A page of an agent's transcript as rows, and the last entry it covers. */
export type SessionPage = {
  messages: Array<MessageRow>;
  toolCalls: Array<ToolCallRow>;
  through: number;
  complete?: boolean;
};

type SourceEntry = Pick<EntryRecord, "kind" | "model" | "data"> & { readonly id: number };

const clip = (text: string) =>
  text.length <= MAX_CELL_CHARS
    ? text
    : `${text.slice(0, MAX_CELL_CHARS)}\n… ${text.length - MAX_CELL_CHARS} characters left out`;

function textOf(content: string | ReadonlyArray<{ type: string; text?: string }>): string {
  return typeof content === "string"
    ? content
    : content
        .flatMap((part) => (part.type === "text" && part.text !== undefined ? [part.text] : []))
        .join("\n");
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

/** The rows of the sessions database that `entries` make. */
export function rowsOf(
  entries: ReadonlyArray<SourceEntry>,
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
          role: "user",
          text: clip(textOf(withoutSender(entry, message.content))),
        });
      } else if (message.role === "assistant") {
        const { usage } = message;
        messages.push({
          ...EMPTY,
          ...base,
          role: "assistant",
          model: `${message.provider}/${message.model}`,
          text: clip(textOf(message.content)),
          inputTokens: usage.input,
          outputTokens: usage.output,
          cacheReadTokens: usage.cacheRead,
          cacheWriteTokens: usage.cacheWrite,
          cost: usage.cost.total,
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
      }
    });
  }
  return { messages, toolCalls };
}

/** `papercut` until 29 December 2026, for snags alone. */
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

/**
 * The tables an owner queries, as `SESSIONS_SCHEMA` in `session-query.ts` describes them.
 * `sync` is this store's own: how far each agent's transcript has been copied.
 */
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
  "CREATE INDEX IF NOT EXISTS messages_user ON messages (at) WHERE role = 'user'",
  `CREATE INDEX IF NOT EXISTS messages_call ON messages (agent_id, tool_call_id)
    WHERE tool_call_id IS NOT NULL`,
  `CREATE TABLE IF NOT EXISTS tool_calls (
    agent_id TEXT NOT NULL, entry INTEGER NOT NULL, call_id TEXT NOT NULL, name TEXT NOT NULL,
    arguments TEXT NOT NULL, at INTEGER, PRIMARY KEY (agent_id, entry, call_id))`,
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
  `CREATE VIEW IF NOT EXISTS turns AS
    WITH starts AS (
      SELECT agent_id, entry, at, source, author,
        LEAD(entry) OVER (PARTITION BY agent_id ORDER BY entry, seq) AS next_entry
      FROM messages WHERE role = 'user')
    SELECT s.agent_id, s.entry AS first_entry, s.next_entry, s.source, s.author, s.at AS started_at,
      MAX(m.at) AS ended_at, (MAX(m.at) - s.at) / 1000.0 AS seconds,
      SUM(m.role = 'assistant') AS model_calls, SUM(m.role = 'tool_result') AS tool_results,
      COALESCE(SUM(m.cost), 0) AS cost
    FROM starts s JOIN messages m ON m.agent_id = s.agent_id AND m.entry >= s.entry
      AND (s.next_entry IS NULL OR m.entry < s.next_entry)
    GROUP BY s.agent_id, s.entry`,
  `CREATE TABLE IF NOT EXISTS sandbox_events (
    agent_id TEXT NOT NULL, at INTEGER NOT NULL, event TEXT NOT NULL, instance TEXT NOT NULL, details TEXT NOT NULL)`,
  "CREATE INDEX IF NOT EXISTS sandbox_events_at ON sandbox_events (at)",
  "CREATE INDEX IF NOT EXISTS e2b_at ON sandbox_events (at) WHERE instance = 'e2b' AND event IN ('usage', 'stopped')",
  // Cloudflare bills each row written, so a batch is one, and the view has a row for each event.
  `CREATE TABLE IF NOT EXISTS app_batches (
    id INTEGER PRIMARY KEY, received_at INTEGER NOT NULL, visit TEXT NOT NULL, n INTEGER NOT NULL,
    device TEXT NOT NULL, build TEXT NOT NULL, release TEXT NOT NULL, events TEXT NOT NULL)`,
  `CREATE VIEW IF NOT EXISTS app_events AS
    SELECT json_extract(e.value, '$[0]') AS at, json_extract(e.value, '$[1]') AS kind,
      json_extract(e.value, '$[2]') AS path, json_extract(e.value, '$[3]') AS details,
      b.visit, b.device, b.build, b.release, b.received_at
    FROM app_batches b JOIN json_each(b.events) e`,
  `CREATE TABLE IF NOT EXISTS sync (
    agent_id TEXT PRIMARY KEY, through INTEGER NOT NULL, synced_at INTEGER NOT NULL)`,
];

/** A copy of every transcript of one owner, in tables to query. */
export class SessionStore {
  readonly #sql: Sql;
  readonly #pending = new Map<string, { through: number; busy: boolean; updatedAt: number }>();

  constructor(sql: Sql) {
    this.#sql = sql;
    renamePapercuts(sql);
    for (const statement of SCHEMA) {
      sql.exec(statement);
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

  addAppBatch({ visit, n, device, build, events }: AppBatch, release: string, now: number): void {
    this.#sql.exec(
      `INSERT INTO app_batches (received_at, visit, n, device, build, release, events)
       SELECT ?, ?, ?, ?, ?, ?, ? WHERE NOT EXISTS (
         SELECT 1 FROM (SELECT visit, n FROM app_batches ORDER BY id DESC LIMIT ?) WHERE visit = ? AND n = ?)`,
      now,
      visit,
      n,
      device,
      build,
      release,
      JSON.stringify(events),
      APP_BATCHES_AGAIN,
      visit,
      n,
    );
    // A few of the oldest at a time: to look through all of them would read them all.
    this.#sql.exec(
      `DELETE FROM app_batches WHERE received_at < ? AND id IN (SELECT id FROM app_batches ORDER BY id LIMIT ?)`,
      now - APP_BATCHES_MS,
      APP_BATCHES_FORGOTTEN,
    );
  }

  /** Rewrites only the agents that changed: every query copies first, and Cloudflare bills each row written. */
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

  /** Changed agents not yet copied, plus busy agents and interrupted copies from earlier batches. */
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
    for (const row of page.messages) {
      this.#sql.exec(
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
    const pending = this.#pending.get(agentId);
    const complete = page.complete !== false && pending?.busy !== true;
    if (!complete && pending?.through === page.through) {
      return;
    }
    this.#sql.exec(
      `INSERT INTO sync (agent_id, through, synced_at) VALUES (?, ?, ?)
       ON CONFLICT (agent_id) DO UPDATE SET through = MAX(through, excluded.through), synced_at = excluded.synced_at`,
      agentId,
      page.through,
      complete ? now : 0,
    );
    if (pending !== undefined) {
      if (complete && pending.updatedAt < now) {
        this.#pending.delete(agentId);
      } else {
        pending.through = page.through;
      }
    }
  }
}
