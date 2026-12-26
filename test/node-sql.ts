import { DatabaseSync } from "node:sqlite";
import type { Sql } from "../src/sql.ts";

/** Node's SQLite as a Durable Object offers its own. */
export function nodeSql(): Sql {
  const database = new DatabaseSync(":memory:");
  return {
    exec<Row extends Record<string, SqlStorageValue>>(
      query: string,
      ...bindings: Array<string | number | null>
    ) {
      const rows = database.prepare(query).all(...bindings);
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- As with SqlStorage, the caller names the row its query has.
      return { toArray: () => rows as Array<Row> };
    },
  };
}
