import { rejects } from "node:assert/strict";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context";
import { expect, it } from "vite-plus/test";
import { toTimelineEntries } from "../src/timeline-view.ts";
import type { AgentFleetReport } from "../src/protocol.ts";
import type { PortalRow } from "../src/portals.ts";
import type { Schedule } from "../src/schedule.ts";
import { record, restore } from "./agent-restart.ts";
import type { Commits } from "./agent-restart.ts";
import { fc } from "./property.ts";

const points = [
  "before abort",
  "after abort",
  "schedules",
  "portals",
  "before machine",
  "after machine",
  "before unwatch",
  "after unwatch",
] as const;

it("a second whole Stop finishes the cleanup and clears the list when the first was interrupted", async () => {
  await fc.assert(
    fc.asyncProperty(
      fc.constantFrom(...points),
      fc.boolean(),
      fc.integer({ min: 1, max: 4 }),
      async (point, steer, count) => {
        const commits: Commits = [];
        const owner = record.owner;
        let lost = false;
        const interrupt = (step: string) => {
          if (step === point && !lost) {
            lost = true;
            throw new Error("Interrupted");
          }
        };
        const portals = Array.from({ length: count }, (_, i) => ({
          port: 4000 + i,
          title: `App ${i}`,
          path: "/",
          command: "serve",
        }));
        let listedSchedules: ReadonlyArray<Schedule> = [];
        let listedPortals: ReadonlyArray<PortalRow> = portals;
        let watching = true;
        let running = true;
        let status: string | undefined;
        const setup: NonNullable<Parameters<typeof restore>[2]> = (control) => {
          Object.assign(control, {
            setSchedules: async (_owner: string, _id: string, now: ReadonlyArray<Schedule>) => {
              if (now.length === 0) {
                interrupt("schedules");
              }
              listedSchedules = now;
            },
            setPortals: async (_owner: string, _id: string, now: ReadonlyArray<PortalRow>) => {
              listedPortals = now;
              return true;
            },
            unwatch: async () => {
              interrupt("before unwatch");
              watching = false;
              interrupt("after unwatch");
            },
            reportAgentState: async (_owner: string, _id: string, report: AgentFleetReport) => {
              status = report.status;
              return [];
            },
          });
        };
        const machine = (run: Awaited<ReturnType<typeof restore>>) => {
          run.agent.sandbox.stop = async () => {
            interrupt("before machine");
            running = false;
            interrupt("after machine");
            return undefined;
          };
          return run;
        };
        let run = machine(await restore(commits, undefined, setup));
        try {
          const { agent, state } = run;
          const { kv } = state.storage;
          const sent = { owner, author: owner, requester: owner, source: "user" as const };
          await agent.deliver({ ...sent, id: "run", text: "Review" });
          await run.asleep;
          await agent.deliver({ ...sent, id: "late", text: "Also check this", steer });
          for (let i = 0; i < count; i++) {
            await agent.schedules.add({
              message: `Wake ${i}`,
              time: { once: 10_000 + i },
              nextAt: 10_000 + i,
              maxMinutes: 10,
            });
          }
          kv.put("portals", portals);
          expect(listedSchedules).toHaveLength(count);
          const abort = agent.harness.abort.bind(agent.harness);
          Object.assign(agent.harness, {
            abort: async () => {
              interrupt("before abort");
              const result = await abort();
              interrupt("after abort");
              return result;
            },
          });
          const put = kv.put.bind(kv);
          kv.put = (key, value) => {
            put(key, value);
            if (key === "portals") {
              interrupt("portals");
            }
          };
          await rejects(agent.stop(owner), /Interrupted/);
          expect(lost).toBe(true);
          await run.pi.close(context);
          run = machine(await restore(commits, state, setup));
          for (let attempt = 1; attempt <= 2; attempt++) {
            await run.agent.stop(owner);
            expect(run.agent.listSchedules()).toEqual([]);
            expect(kv.get("portals")).toEqual([]);
            expect(listedSchedules).toEqual([]);
            expect(listedPortals).toEqual([]);
            expect({ watching, running, status }).toEqual({
              watching: false,
              running: false,
              status: "stopped",
            });
            expect((await run.pi.inspect(context)).submissions).toEqual([]);
            const { items } = await run.root.entries(
              { order: "ascending" },
              100,
              undefined,
              context,
            );
            expect(
              toTimelineEntries(items)
                .filter(({ source }) => source === "stopped" || source === "withdrawn")
                .map(({ source, messageId }) => [source, messageId]),
            ).toEqual([
              ["stopped", undefined],
              ["withdrawn", "late"],
            ]);
          }
        } finally {
          await run.close();
        }
      },
    ),
    {
      numRuns: 12,
      examples: points.map((point): [typeof point, boolean, number] => [point, true, 1]),
    },
  );
});
