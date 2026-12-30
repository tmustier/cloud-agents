import { gunzip, gzip, isGzip } from "./gzip";
import type { DueText, ExportPage, SqlValue } from "./sessions";

/** `page` with each compressed text back in `text`, and nothing left in `text_gz`. */
export async function openPage(page: ExportPage): Promise<ExportPage> {
  const text = page.columns.indexOf("text");
  const packed = page.columns.indexOf("text_gz");
  if (text < 0 || packed < 0) {
    return page;
  }
  const rows = await Promise.all(
    page.rows.map(async (row) => {
      const bytes = row[packed];
      if (typeof bytes !== "object" || bytes === null || !isGzip(bytes)) {
        return row;
      }
      const opened = [...row];
      opened[text] = await gunzip(bytes);
      opened[packed] = null;
      return opened;
    }),
  );
  return { ...page, rows };
}

/** Each text of `due` with its gzip. */
export function packTexts(due: ReadonlyArray<DueText>) {
  return Promise.all(due.map(async (row) => ({ ...row, gz: await gzip(row.text) })));
}

/** The cells of an answer, with gzip opened as text until `budget` characters, and other bytes named by their size. */
export async function openCells(
  rows: ReadonlyArray<ReadonlyArray<SqlValue>>,
  budget: number,
): Promise<Array<Array<string | number | null>>> {
  let left = budget;
  const opened: Array<Array<string | number | null>> = [];
  for (const row of rows) {
    const cells: Array<string | number | null> = [];
    for (const value of row) {
      if (typeof value !== "object" || value === null) {
        cells.push(value);
      } else if (isGzip(value) && left > 0) {
        const text = await gunzip(value);
        left -= text.length;
        cells.push(text);
      } else {
        cells.push(
          `[${value.byteLength} bytes${isGzip(value) ? " of gzip; select fewer rows to read it" : ""}]`,
        );
      }
    }
    opened.push(cells);
  }
  return opened;
}

/** What a Sessions object gives an export. */
export type ExportSource = {
  schema: () => Promise<Array<{ type: string; name: string; sql: string }>>;
  page: (table: string, after: Array<SqlValue> | undefined) => Promise<ExportPage>;
};

/** Builds the SQLite file from the export's lines: tables, then their rows, then indexes and views. */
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

/** Writes every table of `source` as lines of JSON through `append`; answers how many rows of each it wrote. */
export async function exportLines(
  source: ExportSource,
  append: (line: string) => Promise<void>,
): Promise<Record<string, number>> {
  const schema = await source.schema();
  await append(`${JSON.stringify({ schema })}\n`);
  const counts: Record<string, number> = {};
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
      after = page.after;
    }
  }
  return counts;
}
