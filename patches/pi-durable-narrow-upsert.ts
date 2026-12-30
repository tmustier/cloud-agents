// Temporary patch of @earendil-works/pi-durable 1.12.0, until https://github.com/earendil-works/pi/issues/12285 is
// released. Drop this file, its uses in vite.config.ts and test/pi-durable-narrow-upsert.test.ts once pi-durable stops
// setting every indexed column of a stored task or submission.
//
// SQLite rewrites the entry of every index whose column an upsert's SET names, changed or not: a task's six columns cost
// six rows written each time it moves, though only its record and now and then its status change. The patch reads the
// stored indexed columns of the commit's tasks and submissions first, and sets only those that differ. New rows are
// inserted as before, and the stored rows come out the same.

/** The module the patch changes, as Vite and Node name it. */
export const PATCHED_MODULE =
  /[/\\]@earendil-works[/\\]pi-durable[/\\]dist[/\\]storage[/\\]sqlite[/\\]commit\.js$/;

const TASKS = `await insertRows(executor, tables.tasks, ["id", "conversation_id", "kind", "status", "abort_requested", "background", "record"], [...this.#tasks.values()], \`ON CONFLICT(id) DO UPDATE SET conversation_id = excluded.conversation_id, kind = excluded.kind,
				status = excluded.status, abort_requested = excluded.abort_requested,
				background = excluded.background, record = excluded.record\`);`;
const SUBMISSIONS = `await insertRows(executor, tables.submissions, ["id", "conversation_id", "request_id", "status", "record"], [...this.#submissions.values()], \`ON CONFLICT(id) DO UPDATE SET conversation_id = excluded.conversation_id,
				request_id = excluded.request_id, status = excluded.status, record = excluded.record\`);`;

const UPSERT_CHANGED = `
// cloud-agents: temporary patch pending https://github.com/earendil-works/pi/issues/12285 (patches/pi-durable-narrow-upsert.ts).
/** Upserts \`rows\` (id first, record last, indexed columns between), setting of a stored row only the indexed columns that differ. */
async function upsertChanged(executor, table, columns, rows) {
    if (rows.length === 0)
        return;
    const indexed = columns.slice(1, -1);
    const stored = new Map();
    for (const row of await readRows(executor, \`SELECT id, \${indexed.join(", ")} FROM \${table} WHERE id IN (SELECT value FROM json_each(?))\`, rows.map((row) => row[0])))
        stored.set(row.id, row);
    const groups = new Map();
    for (const row of rows) {
        const before = stored.get(row[0]);
        const changed = before === undefined ? indexed : indexed.filter((column, index) => before[column] !== row[index + 1]);
        const key = changed.join(", ");
        const group = groups.get(key);
        if (group === undefined)
            groups.set(key, { changed, rows: [row] });
        else
            group.rows.push(row);
    }
    for (const { changed, rows: group } of groups.values()) {
        const set = [...changed, columns[columns.length - 1]].map((column) => \`\${column} = excluded.\${column}\`).join(", ");
        await insertRows(executor, table, columns, group, \`ON CONFLICT(id) DO UPDATE SET \${set}\`);
    }
}
`;

/** pi-durable's commit.js with the patch; throws when the code it replaces isn't there, as after an upgrade. */
export function patchCommit(code: string): string {
  if (!code.includes(TASKS) || !code.includes(SUBMISSIONS)) {
    throw new Error(
      "pi-durable's commit.js changed: see whether https://github.com/earendil-works/pi/issues/12285 is fixed, then drop or update patches/pi-durable-narrow-upsert.ts",
    );
  }
  return (
    code
      .replace(
        TASKS,
        `await upsertChanged(executor, tables.tasks, ["id", "conversation_id", "kind", "status", "abort_requested", "background", "record"], [...this.#tasks.values()]);`,
      )
      .replace(
        SUBMISSIONS,
        `await upsertChanged(executor, tables.submissions, ["id", "conversation_id", "request_id", "status", "record"], [...this.#submissions.values()]);`,
      ) + UPSERT_CHANGED
  );
}

/** For Vite and Rolldown: the Worker's build, its development server and Vitest. */
export const narrowUpsert = {
  name: "pi-durable-narrow-upsert",
  transform(code: string, id: string) {
    return PATCHED_MODULE.test(id.split("?")[0] ?? id)
      ? { code: patchCommit(code), map: null }
      : null;
  },
};
