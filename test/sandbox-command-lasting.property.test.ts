import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { expect, it } from "vite-plus/test";
import { withLastingCommands } from "../src/lasting-commands.ts";
import type { CommandRun } from "../src/lasting-commands.ts";
import { fake } from "./node-worker.ts";
import { fc } from "./property.ts";

it("one durable command memo authorizes only one start, even if competing attempts read it before the winner commits", async () => {
  await fc.assert(
    fc.asyncProperty(
      fc.scheduler(),
      fc.array(fc.integer({ min: 1, max: 4 }), { minLength: 1, maxLength: 5 }),
      async (scheduler, waves) => {
        let memo: string | undefined;
        const runs: Array<CommandRun> = [];
        for (const count of waves) {
          const extension = withLastingCommands(
            fake({ tools: [{ name: "bash", execute: async () => ({}) }] }),
            (run) => {
              runs.push(run);
              return fake({});
            },
            async () => {},
            async () => {
              throw new Error("unexpected wake");
            },
          );
          const bash = extension.tools?.[0];
          if (!bash) {
            throw new Error("missing bash");
          }
          const attempts = Array.from({ length: count }, () =>
            bash.execute(
              {},
              fake({
                async memo(name: string, candidate: unknown) {
                  expect(name).toBe("command");
                  await scheduler.schedule(
                    Promise.resolve(),
                    typeof candidate === "string" ? "commit" : "read",
                  );
                  if (typeof candidate === "string") {
                    memo ??= candidate;
                  }
                  return memo;
                },
                retainedOutput: () => ({ text: "" }),
              }),
              BACKGROUND_CONTEXT,
            ),
          );
          await scheduler.waitIdle();
          await Promise.all(attempts);
        }
        expect(memo).toBeDefined();
        expect(runs.map((run) => run.id)).toEqual(
          Array.from({ length: waves.reduce((a, b) => a + b, 0) }, () => memo),
        );
        expect(runs.filter((run) => !run.isRestarted)).toHaveLength(1);
      },
    ),
  );
});
