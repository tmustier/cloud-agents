import { DatabaseSync } from "node:sqlite";
import type { Sql } from "../src/sql.ts";

/** Node's SQLite as a Durable Object offers its own. */
export function nodeSql(database = new DatabaseSync(":memory:")): Sql {
  return {
    exec<Row extends Record<string, SqlStorageValue>>(
      query: string,
      ...bindings: Array<string | number | null | ArrayBuffer>
    ) {
      const statement = database.prepare(query);
      const values = bindings.map((value) =>
        typeof value === "object" && value !== null ? new Uint8Array(value) : value,
      );
      if (statement.columns().length === 0) {
        const rowsWritten = Number(statement.run(...values).changes);
        return Object.assign([].values(), { toArray: () => [], rowsWritten });
      }
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- As with SqlStorage, the caller names the row its query has.
      const rows = statement
        .all(...values)
        .map((row) =>
          Object.fromEntries(
            Object.entries(row).map(([name, value]) => [
              name,
              ArrayBuffer.isView(value) ? value.slice().buffer : value,
            ]),
          ),
        ) as Array<Row>;
      return Object.assign(rows.values(), { toArray: () => rows, rowsWritten: 0 });
    },
  };
}
