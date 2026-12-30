import { fauxAssistantMessage } from "@earendil-works/pi-ai/providers/faux";
import { expect, it } from "vite-plus/test";
import { Watchdog, watchedCalls, WATCHDOG_TIMING } from "../src/watchdog.ts";
import type { Watched, Work } from "../src/watchdog.ts";
import { fc } from "./property.ts";

it("never applies a delayed HUNG verdict to a replacement tool or run", async () => {
  const calls = fc.subarray([1, 2, 3, 4], { minLength: 1 });
  await fc.assert(
    fc.asyncProperty(
      calls,
      calls,
      fc.constantFrom("same", "same", "end", "abort", "next", "refused", "OK"),
      async (before, after, change) => {
        const start = Date.now() - WATCHDOG_TIMING.longToolMs - 1;
        const work = (ids: Array<number>, first: number): Work<number> => ({
          first,
          partial: "",
          running: ids.map((id) => ({
            id,
            call: `read ${id}`,
            startedAt: start,
            output: "",
            outputSize: 0,
          })),
        });
        let current: Work<number> | undefined = work(before, 1);
        let kept: Watched | undefined;
        const events: Array<string> = [];
        const watchdog = new Watchdog<number>(
          {
            kept: {
              get: () => kept,
              put: (value) => {
                kept = value;
              },
            },
            work: async () => current,
            async *entriesFrom() {
              yield* [];
            },
            async *entriesBack() {
              yield* [];
            },
            ask: async () => {
              events.push("ask");
              current = change === "end" ? undefined : work(after, change === "next" ? 2 : 1);
              if (change === "abort") {
                watchdog.watch(false);
              }
              return change === "OK" ? "OK" : "HUNG: asleep";
            },
            note: async (_text, first) => {
              events.push(`note ${first}`);
              return change !== "refused";
            },
            stop: async (ids) => {
              events.push(`stop ${ids.join()}`);
            },
            onError: (error) => {
              throw error;
            },
          },
          { ...WATCHDOG_TIMING, checkIntervalMs: 0 },
        );
        await watchdog.look();
        const stillHere = after.filter((id) => before.includes(id));
        const expected = ["ask"];
        if (stillHere.length > 0 && (change === "same" || change === "refused")) {
          expected.push("note 1");
          if (change === "same") {
            expected.push(`stop ${stillHere.join()}`);
            await watchdog.look();
          }
        }
        expect(events).toEqual(expected);
      },
    ),
  );
});

it("labels calls by their first occurrence in their own round, even on revisiting it", async () => {
  const key: fc.Arbitrary<string> = fc.constantFrom("A", "B", "__proto__");
  await fc.assert(
    fc.asyncProperty(
      fc.array(fc.array(key, { minLength: 1 }), { minLength: 1 }),
      async (rounds) => {
        const lookup = watchedCalls(async (entry) => ({
          model: [
            fauxAssistantMessage(
              (rounds[entry] ?? []).map((id, index) => ({
                type: "toolCall",
                name: "read",
                id,
                arguments: { entry, index },
              })),
            ),
          ],
        }));
        for (const [entry, ids] of [
          ...rounds.entries(),
          ...Array.from(rounds.entries()).reverse(),
        ]) {
          for (const id of new Set([...ids, "missing"])) {
            const index = ids.indexOf(id);
            expect(await lookup(entry, id)).toBe(
              index < 0 ? undefined : `read: ${JSON.stringify({ entry, index })}`,
            );
          }
        }
      },
    ),
  );
});
