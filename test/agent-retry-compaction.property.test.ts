import { CompactionTask, GenerationTask, ROOT_CONVERSATION_ID } from "@earendil-works/pi-durable";
import type {
  CommitChange,
  CompactionResult,
  LiveState,
  TaskId,
  TaskOutcome,
  JsonObject,
} from "@earendil-works/pi-durable";
import { expect, it } from "vite-plus/test";
import { AfterFailedRun } from "../src/model-retry.ts";
import { fc } from "./property.ts";

function taskId(id: number) {
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- Pi gives its numeric fixture IDs a private brand.
  return id as TaskId<CompactionResult>;
}
const run = taskId(12);
const child = taskId(13);
const generation = {
  id: run,
  conversationId: ROOT_CONVERSATION_ID,
  kind: GenerationTask.definition.name,
  version: 1,
  input: {},
  background: false,
  abortRequested: false,
};
const finished = {
  type: "task",
  value: {
    ...generation,
    state: { status: "terminal", outcome: { status: "failed", error: { message: "failed" } } },
  },
} as const satisfies CommitChange;
const scenario = fc.record({
  reason: fc.constantFrom("threshold", "overflow", "background"),
  result: fc.constantFrom("failed", "summary", "empty"),
  stale: fc.boolean(),
});

it("keeps the inbox only for a failed blocking summary, including after reopening", async () => {
  await fc.assert(
    fc.asyncProperty(scenario, async ({ reason, result, stale }) => {
      const blocking = reason !== "background";
      const trigger = reason === "background" ? "threshold" : reason;
      const summary: JsonObject = result === "summary" ? { entryId: 1 } : {};
      const outcome: TaskOutcome<JsonObject> =
        result === "failed"
          ? { status: "failed", error: { message: "failed" } }
          : { status: "completed", result: summary };
      const value = {
        ...generation,
        id: child,
        kind: CompactionTask.definition.name,
        input: { reason: trigger },
        background: !blocking,
        ...(blocking && { owner: run }),
        state: {
          status: "terminal",
          outcome,
        },
      } as const;
      const live: LiveState = { run: { taskId: run, inputs: [], turns: 0 } };
      if (result === "failed") {
        live.compactionFailure = { taskId: child, trigger, error: "failed" };
      } else if (stale && result === "empty") {
        live.compactionFailure = {
          taskId: taskId(8),
          trigger: "manual",
          error: "earlier",
        };
      }
      const expected =
        blocking && (result === "failed" || (result === "empty" && reason === "overflow"))
          ? "keep"
          : "continue";
      const running = new AfterFailedRun();
      running.observe([{ type: "task", value }]);
      expect(running.policy()).toBe(expected);
      const reopened = new AfterFailedRun();
      const checkpoint = {
        phase: "prepare",
        attempt: 1,
        ...(blocking && { compacted: child }),
      };
      const current = { ...generation, state: { status: "pending", checkpoint } } as const;
      await reopened.initialize(live, async (id) =>
        id === run ? current : id === child ? value : undefined,
      );
      expect(reopened.policy()).toBe(expected);
      reopened.observe([finished]);
      expect(reopened.policy()).toBe("continue");
      for (const changes of [
        [finished, { type: "task", value }],
        [{ type: "task", value }, finished],
      ] as const) {
        const ended = new AfterFailedRun();
        ended.observe(changes);
        expect(ended.policy()).toBe("continue");
      }
      running.modelAnswered();
      expect(running.policy()).toBe("continue");
    }),
  );
});
