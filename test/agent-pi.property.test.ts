import { DatabaseSync } from "node:sqlite";
import { BACKGROUND_CONTEXT as ctx } from "@earendil-works/chord/context";
import type {
  ConversationId,
  StorageWrite,
  SubmissionId,
  TaskId,
} from "@earendil-works/pi-durable";
import { SqliteStorage } from "@earendil-works/pi-durable/storage/sqlite";
import { NodeSqliteDatabase } from "@earendil-works/pi-durable/storage/sqlite/node";
import { expect, it } from "vite-plus/test";
import { fc } from "./property.ts";

const key = fc.constantFrom("rose", "__proto__", "🪻", "س", "e\u0301");
const slot = fc.constantFrom(0, 1, 2);
const change = fc.record({
  slot,
  conversation: slot,
  kind: key,
  request: fc.option(key),
  abortRequested: fc.boolean(),
  background: fc.boolean(),
  running: fc.boolean(),
  queued: fc.boolean(),
  payload: fc.string(),
});
type Row = Extract<StorageWrite, { type: "task" | "submission" }>;
it("stores the last replacement of every row without rewriting unchanged indexes", async () => {
  const batch = fc.array(change, { minLength: 1, maxLength: 4 });
  const call = fc.array(batch, { minLength: 1, maxLength: 3 });
  await fc.assert(
    fc.asyncProperty(fc.array(call, { minLength: 2, maxLength: 5 }), async (calls) => {
      const db = new DatabaseSync(":memory:");
      const storage = await SqliteStorage.open(new NodeSqliteDatabase(db));
      try {
        // SQLite fires UPDATE OF even when SET assigns the old value; that still costs an index write on Cloudflare.
        for (const [table, columns] of Object.entries({
          tasks: ["conversation_id", "kind", "status", "abort_requested", "background"],
          submissions: ["conversation_id", "request_id", "status"],
        })) {
          for (const column of columns) {
            db.exec(`CREATE TRIGGER check_${table}_${column} AFTER UPDATE OF ${column} ON ${table}
 WHEN NEW.${column} IS OLD.${column} BEGIN SELECT RAISE(ABORT,'unchanged ${table}.${column}'); END`);
          }
        }
        const mint = async () => ({
          conversation: await storage.mintId<ConversationId>(),
          task: await storage.mintId<TaskId<null>>(),
          submission: await storage.mintId<SubmissionId>(),
        });
        const ids = [await mint(), await mint(), await mint()] as const;
        const rows = ({
          slot,
          conversation,
          kind,
          request,
          abortRequested,
          background,
          running,
          queued,
          payload,
        }: (typeof calls)[number][number][number]): Array<Row> => {
          const conversationId = ids[conversation].conversation;
          const submission = {
            id: ids[slot].submission,
            conversationId,
            type: "input" as const,
            requestId: request === null ? undefined : `${slot}-${request}`,
          };
          return [
            {
              type: "task",
              value: {
                id: ids[slot].task,
                conversationId,
                kind,
                version: 1,
                input: null,
                background,
                abortRequested,
                state: { status: running ? "running" : "pending", checkpoint: payload },
              },
            },
            {
              type: "submission",
              value: queued
                ? { ...submission, status: "queued" }
                : { ...submission, status: "unanswered", reason: "aborted", detail: payload },
            },
          ];
        };

        const expected = new Map<number, Row>();
        for (const call of calls) {
          const batches = call.map((batch) => batch.flatMap(rows));
          expect(await storage.commit(batches, () => {}, ctx)).toEqual({
            kind: "stored",
            stored: batches.length,
          });
          for (const row of batches.flat()) {
            expected.set(row.value.id, row);
          }
          for (const row of expected.values()) {
            if (row.type === "task") {
              const { id, conversationId, kind, state, abortRequested, background } = row.value;
              expect(
                db
                  .prepare(
                    "SELECT conversation_id, kind, status, abort_requested, background FROM tasks WHERE id=?",
                  )
                  .get(id),
              ).toEqual({
                conversation_id: conversationId,
                kind,
                status: state.status,
                abort_requested: Number(abortRequested),
                background: Number(background),
              });
              expect(await storage.task(id, ctx)).toEqual(row.value);
            } else {
              const { id, conversationId, requestId, status } = row.value;
              expect(
                db
                  .prepare("SELECT conversation_id, request_id, status FROM submissions WHERE id=?")
                  .get(id),
              ).toEqual({ conversation_id: conversationId, request_id: requestId ?? null, status });
              expect(await storage.submission(id, ctx)).toEqual(row.value);
            }
          }
        }
      } finally {
        await storage.close(ctx);
      }
    }),
  );
});
