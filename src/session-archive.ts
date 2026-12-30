import type { ExportPage } from "./sessions";

/** Tables an archive copies whole from the database for each query, beside the months of messages and tool calls. */
export const WHOLE_TABLES = [
  "agents",
  "turns",
  "feedback_results",
  "sandbox_events",
  "app_batches",
];

/** Tables whose old rows move to the archive, a file for each month and batch. */
export const ARCHIVED_TABLES = ["messages", "tool_calls"];

/** Where an owner's archive is in R2. */
export const archivePrefix = (owner: string) => `sessions-archive/${owner}/`;

/** The object of one batch of `table`, named by its month and its first row so that a batch moved again replaces it. */
export const archiveKey = (
  owner: string,
  table: string,
  month: string,
  first: { at: number; rowid: number },
) =>
  `${archivePrefix(owner)}${table}/${month}/${String(first.at).padStart(15, "0")}-${first.rowid}.jsonl.gz`;

/** The table and month of an archive object's key. */
export function partOf(key: string): { table: string; month: string } | undefined {
  const found = /\/(messages|tool_calls)\/(\d{4}-\d{2})\/[^/]+\.jsonl\.gz$/.exec(key);
  return found?.[1] === undefined || found[2] === undefined
    ? undefined
    : { table: found[1], month: found[2] };
}

/** `page` as gzip of one JSON object per row, which DuckDB's read_json and Basin Pipelines also take. */
export async function gzipLines(page: ExportPage): Promise<ArrayBuffer> {
  const text = page.rows
    .map((row) =>
      JSON.stringify(
        Object.fromEntries(
          page.columns.map((column, at) => {
            const value = row[at] ?? null;
            return [column, typeof value === "object" && value !== null ? null : value];
          }),
        ),
      ),
    )
    .join("\n");
  const stream = new Blob([`${text}\n`]).stream().pipeThrough(new CompressionStream("gzip"));
  return new Response(stream).arrayBuffer();
}

/** The months an `archive` argument names: one, such as 2026-11, a range 2026-10..2026-12, or all. */
export function monthsIn(spec: string): ((month: string) => boolean) | undefined {
  const text = spec.trim();
  if (text === "all") {
    return () => true;
  }
  const found = /^(\d{4}-\d{2})(?:\.\.(\d{4}-\d{2}))?$/.exec(text);
  if (found?.[1] === undefined) {
    return undefined;
  }
  const from = found[1];
  const to = found[2] ?? from;
  return (month) => month >= from && month <= to;
}

/**
 * Loads archive files and the database's whole tables into a SQLite file on the agent's machine, and runs queries
 * on it: `load <db> <spec.json>`, `loaded <db>`, `query <db> <sql file> <result file>`.
 */
export const ARCHIVE_PY = `import gzip, json, os, sqlite3, sys
MAX_ROWS, MAX_CELL, MAX_CHARS = 1000, 2000, 400000
command, path = sys.argv[1], sys.argv[2]
if command == "loaded":
    db = sqlite3.connect(path)
    db.execute("CREATE TABLE IF NOT EXISTS _loaded (key TEXT PRIMARY KEY, etag TEXT NOT NULL)")
    print(json.dumps(dict(db.execute("SELECT key, etag FROM _loaded").fetchall())))
elif command == "load":
    spec = json.load(open(sys.argv[3], encoding="utf-8"))
    db = sqlite3.connect(path)
    db.execute("CREATE TABLE IF NOT EXISTS _loaded (key TEXT PRIMARY KEY, etag TEXT NOT NULL)")
    have = {name for (name,) in db.execute("SELECT name FROM sqlite_master")}
    for made in spec["schema"]:
        if made["type"] == "table" and made["name"] not in have:
            db.execute(made["sql"])
    for name in spec["whole"]:
        db.execute('DELETE FROM "%s"' % name)
    with open(spec["wholeRows"], encoding="utf-8") as lines:
        for line in lines:
            item = json.loads(line)
            names = ", ".join('"%s"' % name for name in item["columns"])
            marks = ", ".join("?" for _ in item["columns"])
            db.executemany('INSERT INTO "%s" (%s) VALUES (%s)' % (item["table"], names, marks), item["rows"])
    for chunk in spec["chunks"]:
        with gzip.open(chunk["path"], "rt", encoding="utf-8") as lines:
            for line in lines:
                row = json.loads(line)
                names = ", ".join('"%s"' % name for name in row)
                marks = ", ".join("?" for _ in row)
                db.execute('INSERT OR REPLACE INTO "%s" (%s) VALUES (%s)' % (chunk["table"], names, marks), list(row.values()))
        db.execute("INSERT OR REPLACE INTO _loaded VALUES (?, ?)", (chunk["key"], chunk["etag"]))
    for made in spec["schema"]:
        if made["type"] != "table" and made["name"] not in have:
            db.execute(made["sql"])
    db.commit()
elif command == "query":
    db = sqlite3.connect("file:%s?mode=ro" % path, uri=True)
    cursor = db.execute(open(sys.argv[3], encoding="utf-8").read())
    columns = [column[0] for column in cursor.description or []]
    rows, chars, truncated = [], 0, False
    for row in cursor:
        if len(rows) == MAX_ROWS or chars > MAX_CHARS:
            truncated = True
            break
        cells = []
        for value in row:
            if isinstance(value, bytes):
                value = "[%d bytes]" % len(value)
            elif isinstance(value, str) and len(value) > MAX_CELL:
                value = value[:MAX_CELL] + "\\u2026"
            chars += len(value) if isinstance(value, str) else 8
            cells.append(value)
        rows.append(cells)
    with open(sys.argv[4], "w", encoding="utf-8") as out:
        json.dump({"columns": columns, "rows": rows, "truncated": truncated}, out)
`;
