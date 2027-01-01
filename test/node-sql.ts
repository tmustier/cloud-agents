import { DatabaseSync } from "node:sqlite";
import type { Sql } from "../src/sql.ts";

function onlyOne<Row>([row, ...others]: Array<Row>): Row {
  if (row === undefined || others.length > 0) {
    throw new Error("Expected exactly one row");
  }
  return row;
}

/** Node's SQLite as a Durable Object offers its own. */
export function nodeSql(database = new DatabaseSync(":memory:")): Sql {
  return {
    exec<Row extends Record<string, SqlStorageValue>>(
      query: string,
      ...bindings: Array<string | number | null | ArrayBuffer>
    ): Iterable<Row> & {
      toArray(): Array<Row>;
      one(): Row;
      raw(): Iterable<Array<SqlStorageValue>>;
      readonly columnNames: Array<string>;
      readonly rowsRead: number;
      readonly rowsWritten: number;
    } {
      const statement = database.prepare(query);
      const values = bindings.map((value) =>
        typeof value === "object" && value !== null ? new Uint8Array(value) : value,
      );
      const columns = statement.columns();
      if (columns.length === 0) {
        const empty: Array<Row> = [];
        const emptyRaw: Array<Array<SqlStorageValue>> = [];
        const rowsWritten = Number(statement.run(...values).changes);
        return Object.assign(empty.values(), {
          toArray: () => empty,
          one: () => onlyOne(empty),
          raw: () => emptyRaw.values(),
          columnNames: [],
          rowsRead: 0,
          rowsWritten,
        });
      }
      const columnNames = columns.map((column) => column.name);
      const rawObjects: Array<Record<string, SqlStorageValue>> = statement
        .all(...values)
        .map((row) =>
          Object.fromEntries(
            Object.entries(row).map(([name, value]): [string, SqlStorageValue] => [
              name,
              ArrayBuffer.isView(value)
                ? value.slice().buffer
                : typeof value === "bigint"
                  ? Number(value)
                  : value,
            ]),
          ),
        );
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- As with SqlStorage, the caller names the row its query has.
      const rows = rawObjects as Array<Row>;
      const rawRows: Array<Array<SqlStorageValue>> = rawObjects.map((row) =>
        columnNames.map((name) => row[name] ?? null),
      );
      return Object.assign(rows.values(), {
        toArray: () => rows,
        one: () => onlyOne(rows),
        raw: () => rawRows.values(),
        columnNames,
        rowsRead: rows.length,
        rowsWritten: 0,
      });
    },
  };
}
