import { DatabaseSync } from "node:sqlite";
import type { Sql } from "../src/sql.ts";

/** Node's SQLite as a Durable Object offers its own. */
export function nodeSql(database = new DatabaseSync(":memory:")): Sql {
  return {
    exec<Row extends Record<string, SqlStorageValue>>(
      query: string,
      ...bindings: Array<string | number | null>
    ) {
      const statement = database.prepare(query);
      if (statement.columns().length === 0) {
        return { toArray: () => [], rowsWritten: Number(statement.run(...bindings).changes) };
      }
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- As with SqlStorage, the caller names the row its query has.
      const rows = statement.all(...bindings) as Array<Row>;
      return Object.assign(rows.values(), { toArray: () => rows, rowsWritten: 0 });
    },
  };
}
