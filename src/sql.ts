export type Sql = {
  exec<Row extends Record<string, SqlStorageValue>>(
    query: string,
    ...bindings: Array<string | number | null | ArrayBuffer>
  ): Iterable<Row> & { toArray(): Array<Row>; readonly rowsWritten: number };
};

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
