import { DatabaseSync } from "node:sqlite";

type Value = string | number | null | Uint8Array;

/** Node's SQLite with blobs, as a Durable Object's storage offers it to the image store. */
export function chunkStorage() {
  const database = new DatabaseSync(":memory:");
  return {
    database,
    storage: {
      sql: {
        exec(query: string, ...bindings: Array<Value | ArrayBuffer>) {
          const values = bindings.map((value) =>
            typeof value === "object" && value !== null && !ArrayBuffer.isView(value)
              ? new Uint8Array(value)
              : value,
          );
          const statement = database.prepare(query);
          if (statement.columns().length === 0) {
            statement.run(...values);
            return { toArray: () => [] };
          }
          // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- node:sqlite answers rows of these values.
          const rows = statement.all(...values) as Array<Record<string, Value>>;
          return { toArray: () => rows };
        },
      },
      transactionSync: <T>(closure: () => T): T => closure(),
    },
  };
}

/** Everything `items` gives, in order. */
export async function gather<T>(items: AsyncIterable<T>): Promise<Array<T>> {
  const all: Array<T> = [];
  for await (const item of items) {
    all.push(item);
  }
  return all;
}
