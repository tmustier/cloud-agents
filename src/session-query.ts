import { head } from "./clip.ts";
import { fitsIn, headBytes, partsThatFit } from "./answer-room.ts";
import type { AnswerRoom } from "./answer-room.ts";
import { isJsonObject } from "./parse.ts";

// agent-default (not a user rule): 2026-12-26 — rows one query answers with.
export const MAX_ROWS = 1000;

/** What a query answered: its columns, its rows up to the limit, and how many rows of the database it read. */
export type QueryResult = {
  columns: Array<string>;
  rows: Array<Array<string | number | null>>;
  truncated: boolean;
  rowsRead?: number;
  /** Tool results older than the whole-text window that could not be fetched from their agents' transcripts. */
  notFetched?: number;
};

function cellOf(cell: unknown): string | number | null {
  if (cell === null || typeof cell === "string" || typeof cell === "number") {
    return cell;
  }
  throw new Error("The answer is not a query result");
}

/** A `QueryResult` read back from JSON, or an error saying what is wrong with it. */
export function parseQueryResult(value: unknown): QueryResult {
  const columns = isJsonObject(value) ? value["columns"] : undefined;
  const rows = isJsonObject(value) ? value["rows"] : undefined;
  if (!isJsonObject(value) || !Array.isArray(columns) || !Array.isArray(rows)) {
    throw new Error("The answer is not a query result");
  }
  return {
    columns: columns.map(String),
    rows: rows.map((row) => {
      if (!Array.isArray(row)) {
        throw new Error("The answer is not a query result");
      }
      return row.map(cellOf);
    }),
    truncated: value["truncated"] === true,
    ...(typeof value["rowsRead"] === "number" && { rowsRead: value["rowsRead"] }),
    ...(typeof value["notFetched"] === "number" && { notFetched: value["notFetched"] }),
  };
}

const cellText = (value: string | number | null, maxCell: number): string => {
  const text =
    value === null
      ? "NULL"
      : String(value)
          .replaceAll("\t", " ")
          .replaceAll("\n", String.raw`\n`);
  return text.length > maxCell ? `${head(text, maxCell)}…` : text;
};

const linesOf = ({ columns, rows }: QueryResult, maxCell: number): Array<string> => [
  columns.join("\t"),
  ...rows.map((row) => row.map((value) => cellText(value, maxCell)).join("\t")),
];

const MORE_ROWS = "(more rows; add LIMIT or narrow the query)";

/** `rows` as tab-separated lines under a header, each cell on one line and cut to `maxCell` characters. */
export function asTable(result: QueryResult, maxCell = Infinity): string {
  return `${linesOf(result, maxCell).join("\n")}${result.truncated ? `\n${MORE_ROWS}` : ""}`;
}

// agent-default (not a user rule): 2026-12-26 — how much of one cell a sessions_sql answer shows; 2027-01-02 — less when not one row would fit otherwise.
const CELL_SIZES = [2000, 500, 150];
const NOTE_ROOM: AnswerRoom = { bytes: 400, lines: 1 };

/** The tool's display of a query, whether of recent rows or of an archive: as many whole rows as fit in `room`. */
export function toolTable(result: QueryResult, room: AnswerRoom): string {
  const all = asTable(result, CELL_SIZES[0]);
  if (fitsIn(all, room)) {
    return all;
  }
  const total = `${result.rows.length}${result.truncated ? "+" : ""}`;
  for (const [index, maxCell] of CELL_SIZES.entries()) {
    const lines = linesOf(result, maxCell);
    const cut =
      index === 0 ? "" : ` Cells are cut to ${maxCell} characters; substr() reads the rest.`;
    const whole = `${lines.join("\n")}\n(${result.truncated ? "More rows; add LIMIT or narrow the query" : "All rows"}.${cut})`;
    if (index > 0 && fitsIn(whole, room)) {
      return whole;
    }
    const fit = Math.min(partsThatFit(lines, room, NOTE_ROOM), lines.length - 1);
    if (fit >= 2) {
      return `${lines.slice(0, fit).join("\n")}\n(Rows 1–${fit - 1} of ${total}; the rest would not fit in one answer. Page with LIMIT and OFFSET, or select fewer columns, shorter substr() or aggregates.${cut})`;
    }
    if (index === CELL_SIZES.length - 1) {
      return `${headBytes(lines[0] ?? "", room.bytes - NOTE_ROOM.bytes)}\n(Not one of ${total} rows fits in one answer, even with cells cut to ${maxCell} characters; select fewer columns.)`;
    }
  }
  return all;
}

/** What the events of `sandbox_events` and `app_events` hold, told in the first answer that names the table. */
export const TABLE_NOTES = {
  sandbox_events: `sandbox_events: each agent's sandbox, kept for good since 28 December 2026. Cloudflare instance prefixes: compact 2 GiB, small 3, medium 4, big 6, large 8 (4 CPUs each), huge 16 (8 CPUs). Events and their details: started: reason, from, totalMs, restoreMs, memoryMib, diskMb, preferred (own and project), cpu (the processor's name) and, on Cloudflare, location (where the machine is). ready: networkMs the machine waited for its network, projectMs after the start. kb: kbMs to load the knowledge base on first use and kbBytes downloaded (0 when the machine had it; older versions logged these in ready). usage, at each backup: peakAnon (most bytes programs held), diskUsed, oomKills, moveTo and causes when too small; cpuFullSeconds and cpuHalfSeconds: how long commands kept every CPU busy, and over half of them, in spells of a minute or more. stopped: why, lost when it ended by itself, with Cloudflare's reason; missing for those before 29 December 2026, or when the agent's object restarted meanwhile. Group by agent_id and details.startedAt, taking max oomKills and max allocationUsd (memory and disk up to that sample or stop).`,
  app_events: `app_events: what happened in the owner's page on their devices, each kept for 30 days since 30 December 2026, for finding out why the page misbehaved; the page_use tool (tool_search loads it) sums up from it how they use the page. It holds no text they wrote and no names. A visit is one opening of the page; path is its address; build is the page's script and release the Worker's. kind: opened (the device, how long loading took, the layout), brought back, put away, last visit was cut off (an app that was ended while in use), went and arrived (ms until the place was drawn), focused, left and wrote (keys, how many deleted, how many drawn slowly, the longest), room (the space the keyboard leaves: left is visualViewport.height, which iOS can misreport until the app ends once the device was turned: 0 or less, or all but the bar above the keys; pageHeight is what the page went by), turned (the device, on its side or back), page moved (iOS scrolled the page), odd (what looked wrong, with the whole layout), tapped (isUnheard when no press or navigation followed on a surface that expects one), swiped, held, clicked (a press without a touch), did (what took effect at the Worker), decided and took back (what is held for its undo), key (a shortcut's command), late lift (a tap that the page first took for a hold: ms the finger was down, how late the page heard), lost lift (a press or swipe whose end the page never heard: by what it knew instead; stillness is a swipe of which it heard nothing for two seconds, so the finger may also have rested), slow frames, slow press, busy, slow answer, answers (for each request path: how many, mean ms, longest ms), refused, unreachable, stream ended, error, unhandled, page broke. news in clicked, and in a finger's events that came late, lists the pointer, touch and mouse events before it: type, pointer type, ms from then by the event's own clock, ms it came late. Since 1 January 2027 control in tapped, clicked, held, swiped and wrote is the control's name by the page's source, such as focus-view/Card Archive, and by in went is what led there: tap, hold, swipe, click, key, back or page, for the page by itself. Before that, tapped has the time 400 ms after the lift and the path the tap led to. Start with kind = 'odd' and 'error', then read all of that visit around that time.`,
} as const;

export type NotedTable = keyof typeof TABLE_NOTES;

const NOTED_TABLES: ReadonlyArray<NotedTable> = ["sandbox_events", "app_events"];

/** The tables of `TABLE_NOTES` that `query` names. */
export const notedTablesIn = (query: string): Array<NotedTable> =>
  NOTED_TABLES.filter((table) => new RegExp(`\\b${table}\\b`, "i").test(query));

/** What an answer adds about the tables that `query` names, and which have been told. */
export type TableNotes = { text: string; shown: Array<string> };

/** What an answer adds for the tables `query` names that `shown` lacks, and the tables shown after it. */
export function tableNotes(query: string, shown: ReadonlyArray<string>): TableNotes {
  const fresh = notedTablesIn(query).filter((table) => !shown.includes(table));
  return {
    text: fresh.map((table) => `\n\n${TABLE_NOTES[table]}`).join(""),
    shown: [...shown, ...fresh],
  };
}

/** How the tables read, for the tool. */
export const SESSIONS_TABLES = `Times are Unix milliseconds (datetime(at / 1000, 'unixepoch')); costs are dollars at the providers' API prices, which a subscription doesn't charge. Tables:
- agents(agent_id, name, task, model, status, parent_id, project, repo, created_at, updated_at, archived_at, cost, target, sandbox): target is sandbox or runner:<id>; sandbox is the latest running flag of that machine (1 or 0).
- messages(agent_id, entry, seq, kind, at, role 'user'|'assistant'|'tool_result', source, author, model, text, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, cost, stop_reason, error, tool_call_id, tool_name, is_error, duration_ms): a user message's source is user, agent, child_result, schedule, webhook or another; duration_ms is how long the model call or the tool took; kind pi.compaction is a summary that replaced what came before, with what writing it took since 31 December 2026.
- tool_calls(agent_id, entry, call_id, name, arguments JSON, at): its result is the message with the same agent_id and tool_call_id = call_id.
- feedback(agent_id, entry, call_id, at, kind 'snag'|'blocker'|'missing', surface, note, wanted, context, repo, target, revision, model, thinking, speed, context_tokens, context_window): what got in agents' way, in their words (papercuts, before 29 December 2026). entry is the tool result, revision the Worker build.
- turns(agent_id, first_entry, next_entry, source, author, started_at, ended_at, seconds, model_calls, tool_results, cost): one per message an agent received, until the next.
- sandbox_events(agent_id, at, event, instance, details JSON): each agent's machine: started, ready, kb, usage (peakAnon, diskUsed, oomKills), stopped.
- app_events (a view; at, kind, path, details JSON, visit, device, build, release, received_at): what happened in the owner's page on their devices.
The first answer that names sandbox_events or app_events says what their events and details hold.
Indexes: messages by (agent_id, entry, seq), (agent_id, at), (at), (agent_id, tool_call_id), and user messages by at; tool_calls by (agent_id, entry, call_id) and (agent_id, call_id); turns by (agent_id, first_entry). agent_id LIKE 'abc%', with the first characters of an id in lowercase, uses them too. Other filters, such as tool_name = 'bash' or text LIKE '%word%', read every row, and a subquery read again for each row of the outer query reads them each time.
Tool results over 4,000 characters are whole for 7 days, then keep their first 600 and last 400 characters around a note naming agent, entry and message; an answer fetches up to 200 of them whole from the transcripts, but LIKE, LENGTH and substr see only what is kept. Texts over 100,000 characters are cut. Messages and tool calls older than 28 days, or the oldest past 6 GB, move to the archive of older months, with every text whole (query it with archive); the other tables stay, and feedback keeps only reports whose result is still here. Transcripts keep every entry.`;

/** How the tables read, for the tool and the CLI. */
export const SESSIONS_SCHEMA = `Tables (times are Unix milliseconds; datetime(at / 1000, 'unixepoch') reads one):
- agents(agent_id, name, task, model, status, parent_id, project, repo, created_at, updated_at, archived_at, cost, target, sandbox). target is sandbox or runner:<id>; sandbox is the latest reported running flag (1 or 0) for that environment, not a connection history.
- messages(agent_id, entry, seq, kind, at, role 'user'|'assistant'|'tool_result', source, author, model, text, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, cost, stop_reason, error, tool_call_id, tool_name, is_error, duration_ms). A user message's source says who sent it: user, agent, child_result, schedule, webhook and others. An assistant row's duration_ms is how long the model took, a tool_result's how long the tool ran. A row of kind pi.compaction is a summary that replaced what came before; since 31 December 2026 its model, tokens and cost say what writing it took.
- tool_calls(agent_id, entry, call_id, name, arguments JSON, at); join messages on messages.agent_id = tool_calls.agent_id AND messages.tool_call_id = tool_calls.call_id for the result.
- feedback(agent_id, entry, call_id, at, kind 'snag'|'blocker'|'missing', surface, note, wanted, context, repo, target, revision, model, thinking, speed, context_tokens, context_window): what got in agents' way, in their words. Until 29 December 2026 they could report snags alone, as papercuts. Entry is the tool result, revision the Worker build.
- turns: one row per message an agent received, until the next one: agent_id, first_entry, next_entry, source, author, started_at, ended_at, seconds, model_calls, tool_results, cost.
Every cost is in dollars at the prices of the providers' APIs, which a subscription doesn't charge.
- sandbox_events(agent_id, at, event, instance, details JSON): each agent's sandbox, kept for good since 28 December 2026. Cloudflare instance prefixes: compact 2 GiB, small 3, medium 4, big 6, large 8 (4 CPUs each), huge 16 (8 CPUs). usage has cpuFullSeconds and cpuHalfSeconds: how long commands kept every CPU busy, and over half of them, in spells of a minute or more. started: reason, from, totalMs, restoreMs, memoryMib, diskMb, preferred (own and project), cpu (the processor's name) and, on Cloudflare, location (where the machine is). ready: networkMs the machine waited for its network, projectMs after the start. kb: kbMs to load the knowledge base on first use and kbBytes downloaded (0 when the machine had it; older versions logged these in ready). usage, at each backup: peakAnon (most bytes programs held), diskUsed, oomKills, moveTo and causes when too small. stopped: why, lost when it ended by itself, with Cloudflare's reason; missing for those before 29 December 2026, or when the agent's object restarted meanwhile. Group by agent_id and details.startedAt, taking max oomKills and max allocationUsd (memory and disk up to that sample or stop). Of the Antigravity CLI (instance agy, since 3 January 2027): agy_session, how its session was taken up as a turn began (session resumed, new, applied or told, why, changed, where, bytes) with what the request after it read (input, cacheRead, cost); agy_usage, each turn's check of the usage its stream told against agy's own database (requests, agrees, and database, stream and streamRequests when they differ, or error); agy_impossible, a count that can't be true (why, size, input, cacheRead, cacheWrite, output).
- app_events (a view; at, kind, path, details JSON, visit, device, build, release, received_at): what happened in the owner's page on their devices, each kept for 30 days since 30 December 2026, for finding out why the page misbehaved; the page_use tool (tool_search loads it) sums up from it how they use the page. It holds no text they wrote and no names. A visit is one opening of the page; path is its address; build is the page's script and release the Worker's. kind: opened (the device, how long loading took, the layout), brought back, put away, last visit was cut off (an app that was ended while in use), went and arrived (ms until the place was drawn), focused, left and wrote (keys, how many deleted, how many drawn slowly, the longest), room (the space the keyboard leaves: left is visualViewport.height, which iOS can misreport until the app ends once the device was turned: 0 or less, or all but the bar above the keys; pageHeight is the height the page used), turned (the device, on its side or back), page moved (iOS scrolled the page), odd (what looked wrong, with the whole layout; before 2 January 2027 three of them had other names: keyboard not believed is page height differs from the viewport, nothing hears the taps is taps without effect, and no room to write, told to turn upright is no room to write, turn-upright prompt shown), tapped (isUnheard when no press or navigation followed on a surface that expects one), swiped, held, clicked (a press without a touch), did (what took effect at the Worker), decided and took back (what is held for its undo), key (a shortcut's command), late lift (a tap first handled as a hold: ms the finger was down, and how late its lift event arrived), lost lift (a press or swipe whose lift event never arrived: by is the event that ended it instead; stillness is a swipe with no pointer events for two seconds, so the finger may also have rested), slow frames, slow press, busy, slow answer, answers (for each request path: how many, mean ms, longest ms), refused, unreachable, stream ended, error, unhandled, page broke. The news field of clicked, and of a finger's events that arrived late, lists the pointer, touch and mouse events before it: type, pointer type, ms before by the event's own timestamp, ms it arrived late. Since 1 January 2027 control in tapped, clicked, held, swiped and wrote is the control's name by the page's source, such as focus-view/Card Archive, and by in went is what led there: tap, hold, swipe, click, key, back or page, for the page by itself. Before that, tapped has the time 400 ms after the lift and the path the tap led to. Start with kind = 'odd' and 'error', then read all of that visit around that time.
Indexes: messages by (agent_id, entry, seq), (agent_id, at), (at), (agent_id, tool_call_id) and user messages by at; tool_calls by (agent_id, entry, call_id) and (agent_id, call_id); turns by (agent_id, first_entry). These serve agent_id LIKE 'abc%' too, for the first characters of an id in lowercase. Other filters, such as tool_name = 'bash' or text LIKE '%word%', read every row, and a subquery read again for each row of the outer query reads them each time.
Texts longer than 100,000 characters are cut. Tool results longer than 4,000 characters keep their whole text for 7 days. Then text keeps their first 600 and last 400 characters around a note that names the agent, entry and message, and an answer fetches the whole text from that agent's transcript wherever it shows such a text whole, up to 200 in one answer; past that, or when the agent's object can't be reached at that moment, the text stays as it is and the answer says how many. LIKE, LENGTH and substr on text see only what it keeps. Transcripts keep every entry, archived agents' too, and compaction removes none. Messages and tool calls older than 28 days, or the oldest ones once the database passes 6 GB, move to an archive of older months, with every text whole; agents, turns and the other tables stay, and feedback shows only reports whose result is still here. sessions_sql with archive runs the same SQL on those months on your machine. For analytics over every whole text of recent weeks, sessions_sql's export writes the database as a SQLite file on your machine.`;
