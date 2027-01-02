import { keptOf, refIn } from "./sessions";
import type { ExportPage, SqlValue, TextRef } from "./sessions";

export type FetchTexts = (
  agentId: string,
  refs: ReadonlyArray<Omit<TextRef, "agentId">>,
) => Promise<Array<string | null>>;

// agent-default (not a user rule): 2027-01-01 — distinct agents fetched at once for trimmed texts.
const FETCH_PARALLEL = 12;

export async function wholeTexts(
  cells: ReadonlyArray<ReadonlyArray<SqlValue>>,
  fetch: FetchTexts,
  budget: number,
): Promise<{ rows: Array<Array<SqlValue>>; notFetched: number }> {
  const wanted = new Map<string, Array<{ row: number; column: number; ref: TextRef }>>();
  let count = 0;
  cells.forEach((row, at) =>
    row.forEach((value, column) => {
      const ref = typeof value === "string" ? refIn(value) : undefined;
      if (ref !== undefined) {
        count += 1;
        if (count <= budget) {
          let list = wanted.get(ref.agentId);
          if (list === undefined) {
            list = [];
            wanted.set(ref.agentId, list);
          }
          list.push({ row: at, column, ref });
        }
      }
    }),
  );
  const rows = cells.map((row) => [...row]);
  let fetched = 0;
  const queue = [...wanted.entries()];
  const worker = async () => {
    for (let next = queue.shift(); next !== undefined; next = queue.shift()) {
      const [agentId, places] = next;
      const texts = await fetch(
        agentId,
        places.map(({ ref: { entry, seq } }) => ({ entry, seq })),
      ).catch(() => places.map(() => null));
      places.forEach(({ row, column, ref }, at) => {
        const whole = texts[at];
        const cell = rows[row]?.[column];
        if (typeof whole === "string" && typeof cell === "string") {
          const kept = keptOf(whole, ref);
          if (cell.includes(kept)) {
            rows[row]?.splice(
              column,
              1,
              cell.replace(kept, () => whole),
            );
            fetched += 1;
          }
        }
      });
    }
  };
  await Promise.all(Array.from({ length: Math.min(FETCH_PARALLEL, queue.length) }, worker));
  return { rows, notFetched: count - fetched };
}

export function shownCells(
  rows: ReadonlyArray<ReadonlyArray<SqlValue>>,
): Array<Array<string | number | null>> {
  return rows.map((row) =>
    row.map((value) =>
      typeof value === "object" && value !== null ? `[${value.byteLength} bytes]` : value,
    ),
  );
}

export type ExportSource = {
  schema: () => Promise<Array<{ type: string; name: string; sql: string }>>;
  page: (
    table: string,
    after: Array<SqlValue> | undefined,
  ) => Promise<ExportPage & { notFetched?: number }>;
};

export const LOADER = `import json, sqlite3, sys
source, target = sys.argv[1], sys.argv[2]
db = sqlite3.connect(target)
later = []
with open(source, encoding="utf-8") as lines:
    for line in lines:
        item = json.loads(line)
        if "schema" in item:
            for made in item["schema"]:
                if made["type"] == "table":
                    db.execute(made["sql"])
                else:
                    later.append(made["sql"])
        else:
            names = ", ".join('"%s"' % name for name in item["columns"])
            marks = ", ".join("?" for _ in item["columns"])
            db.executemany('INSERT INTO "%s" (%s) VALUES (%s)' % (item["table"], names, marks), item["rows"])
for sql in later:
    db.execute(sql)
db.commit()
db.close()
`;

export async function exportLines(
  source: ExportSource,
  append: (line: string) => Promise<void>,
): Promise<{ counts: Record<string, number>; notFetched: number }> {
  const schema = await source.schema();
  await append(`${JSON.stringify({ schema })}\n`);
  const counts: Record<string, number> = {};
  let notFetched = 0;
  for (const { name } of schema.filter(({ type }) => type === "table")) {
    counts[name] = 0;
    let after: Array<SqlValue> | undefined;
    for (;;) {
      const page = await source.page(name, after);
      if (page.rows.length === 0) {
        break;
      }
      const rows = page.rows.map((row) =>
        row.map((value) => (typeof value === "object" && value !== null ? null : value)),
      );
      await append(`${JSON.stringify({ table: name, columns: page.columns, rows })}\n`);
      counts[name] += rows.length;
      notFetched += page.notFetched ?? 0;
      after = page.after;
    }
  }
  return { counts, notFetched };
}
