/** The part of a Durable Object's `SqlStorage` that tables of our own need, so that tests can run them on Node's SQLite. */
export type Sql = {
  exec<Row extends Record<string, SqlStorageValue>>(
    query: string,
    ...bindings: Array<string | number | null | ArrayBuffer>
  ): Iterable<Row> & { toArray(): Array<Row>; readonly rowsWritten: number };
};

/** Restrict a watch lookup to one agent or a whole family, using the agent_id index in either case. */
export function watchFilter(agents?: string | ReadonlyArray<string>) {
  if (agents === undefined) {
    return { where: "", values: [] };
  }
  return typeof agents === "string"
    ? { where: "WHERE agent_id = ?", values: [agents] }
    : {
        where: "WHERE agent_id IN (SELECT value FROM json_each(?))",
        values: [JSON.stringify(agents)],
      };
}
