import { defineExtension, defineTask } from "@earendil-works/pi-durable";
import type { YieldDecision } from "@earendil-works/pi-durable";

// Pi leaves a stored task that no code defines pending for good, and its run with it.
export function retiredTasks() {
  return defineExtension({
    name: "retired-tasks",
    tasks: [
      defineTask<null, { phase: "read" }, YieldDecision>({
        name: "cloud.answer-check",
        version: 1,
        initial: () => ({ phase: "read" }),
        phases: {
          read: async (_task, runtime, context) => {
            await runtime.commit(
              () => ({ status: "terminal", outcome: { status: "completed", result: {} } }),
              context,
            );
          },
        },
        abort: (_task, runtime, context) =>
          runtime.commit(() => ({ status: "terminal", outcome: { status: "aborted" } }), context),
      }),
    ],
  });
}
