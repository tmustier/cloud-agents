// Patch of @earendil-works/pi-durable 1.12.0. Drop this file, its uses in vite.config.ts and
// test/pi-durable-partial-flag-indexes.test.ts once pi-durable makes these indexes partial itself.
//
// Every task row has an entry in `tasks_by_abort_requested` and `tasks_by_background`, though `scanTasks` is only ever
// asked for tasks whose flag is set: each new task cost two rows written in them. As partial indexes of the rows whose
// flag is 1 they cost a row only for an aborted or background task, and still serve `abort_requested = 1` and
// `background = 1`. The patch makes them partial after pi-durable's migrations each time storage opens, outside its
// schema versions, so that an unpatched pi-durable still opens the database.

/** The module the patch changes, as Vite and Node name it. */
export const PATCHED_MODULE =
  /[/\\]@earendil-works[/\\]pi-durable[/\\]dist[/\\]storage[/\\]sqlite[/\\]migrations\.js$/;

const APPLY = `    await applyMigrations(database, migrations, { table: schema.tables.durableSchema });
}`;

const PARTIAL = `
// cloud-agents: patches/pi-durable-partial-flag-indexes.ts.
/** Recreates the tasks' flag indexes as partial indexes of the rows whose flag is set, unless they are already. */
async function partialFlagIndexes(database, schema) {
    const { tables, indexes } = schema;
    const wanted = [
        [indexes.tasksByAbortRequested, "abort_requested"],
        [indexes.tasksByBackground, "background"],
    ];
    await database.transaction(async (transaction) => {
        for (const [index, column] of wanted) {
            const stored = await transaction.get("SELECT sql FROM sqlite_master WHERE type = 'index' AND name = ?", index);
            if (stored !== undefined && /\\bWHERE\\b/i.test(String(stored.sql)))
                continue;
            await transaction.exec(\`DROP INDEX IF EXISTS \${index}\`);
            await transaction.exec(\`CREATE INDEX \${index} ON \${tables.tasks} (\${column}, id) WHERE \${column} = 1\`);
        }
    });
}
`;

/** pi-durable's migrations.js with the patch; throws when the code it changes isn't there, as after an upgrade. */
export function patchMigrations(code: string): string {
  if (!code.includes(APPLY)) {
    throw new Error(
      "pi-durable's migrations.js changed: see whether its task flag indexes are partial now, then drop or update patches/pi-durable-partial-flag-indexes.ts",
    );
  }
  return (
    code.replace(
      APPLY,
      `    await applyMigrations(database, migrations, { table: schema.tables.durableSchema });
    await partialFlagIndexes(database, schema);
}`,
    ) + PARTIAL
  );
}

/** For Vite and Rolldown: the Worker's build, its development server and Vitest. */
export const partialFlagIndexes = {
  name: "pi-durable-partial-flag-indexes",
  transform(code: string, id: string) {
    return PATCHED_MODULE.test(id.split("?")[0] ?? id)
      ? { code: patchMigrations(code), map: null }
      : null;
  },
};
