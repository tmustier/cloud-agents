/** The part of a Durable Object's `SqlStorage` that tables of our own need, so that tests can run them on Node's SQLite. */
export type Sql = {
  exec<Row extends Record<string, SqlStorageValue>>(
    query: string,
    ...bindings: Array<string | number | null>
  ): { toArray(): Array<Row> };
};
