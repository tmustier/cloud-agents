import { deepStrictEqual, equal, ok } from "node:assert/strict";
import { afterEach, it, vi } from "vite-plus/test";
import { IDLE } from "../src/timeline.ts";
import type { Known, TimelineEntry, TimelineLive } from "../src/timeline.ts";
import { answerPage } from "./answer-page.ts";
import { fc } from "./property.ts";

afterEach(() => {
  vi.unstubAllGlobals();
});

const task = fc.record({
  older: fc.array(fc.constantFrom(0, 3, 25_000, 48_000, 99_000, 99_400, 99_480, 99_550), {
    maxLength: 6,
  }),
  gap: fc.boolean(),
  position: fc.integer({ min: -400, max: 400 }),
  partial: fc.string(),
  newer: fc.boolean(),
  outOfRoom: fc.boolean(),
});
const answer = (id: number, text: string): TimelineEntry => ({
  id,
  role: "assistant",
  parts: [{ type: "text", text }],
});

it("a device reload keeps the latest visible tail, live work and matching place, and offers to resume only a complete window", async () => {
  await fc.assert(
    fc.asyncProperty(task, async ({ older, gap, position, partial, newer, outOfRoom }) => {
      const { kept: tab, items, storage } = await answerPage();
      const prompt = { ...answer(1, "Report?"), role: "user" as const };
      const entries = [
        prompt,
        answer(2, "Looking"),
        ...older.map((size, i) => answer(i + 3, "x".repeat(size))),
        answer(older.length + 3, "Found it"),
      ];
      const known: Known = gap
        ? { entries: entries.filter((one) => one.id !== 2), gaps: [{ after: 1, through: 2 }] }
        : { entries };
      const live: TimelineLive = {
        ...IDLE,
        busy: true,
        partial: [{ type: "text", text: partial }],
        tools: [{ name: "read", callId: "a", status: "running", output: partial }],
        queued: [{ id: 6, steer: true, text: "Another" }],
      };
      const revision = "build-1";
      const active = { revision, entries: entries.slice(2), earlier: 2, live: IDLE };
      tab.keep("bird", { timeline: active, known }, 1, "now");
      const through = entries.at(-1)?.id;
      ok(through);
      const place = { row: String(through), top: position };
      tab.setPlace("bird", place);
      if (outOfRoom) {
        storage.refused = "kept/chat/bird";
      }
      const extra = newer ? [answer(through + 1, "New")] : [];
      tab.keep(
        "bird",
        {
          timeline: { ...active, live, entries: [...active.entries, ...extra] },
          known: { ...known, entries: [...known.entries, ...extra] },
        },
        2,
        "now",
      );
      const inMemory = tab.kept("bird");
      deepStrictEqual(inMemory?.timeline.live, live);
      deepStrictEqual(inMemory?.place, newer ? undefined : { ...place, through });
      const onDisk = items.get("kept/chat/bird");
      ok(onDisk && onDisk.length <= 100_000);
      vi.resetModules();
      const reopened = (await import("../web/kept.ts")).kept("bird");
      ok(reopened);
      const advanced = newer && !outOfRoom;
      const available = [...known.entries, ...(advanced ? extra : [])];
      const saved = reopened.known;
      ok(saved.entries.length > 0);
      deepStrictEqual(saved.entries, available.slice(-saved.entries.length));
      deepStrictEqual(reopened.timeline.entries, saved.entries);
      deepStrictEqual(reopened.timeline.live, outOfRoom ? IDLE : live);
      deepStrictEqual(reopened.place, advanced ? undefined : { ...place, through });
      const first = saved.entries[0]?.id;
      ok(first);
      equal(saved.earlier, first === 1 ? undefined : first - 1);
      deepStrictEqual(saved.gaps, first === 1 ? known.gaps : undefined);
      const complete = active.entries.every((entry) =>
        saved.entries.some((one) => one.id === entry.id),
      );
      equal(reopened.timeline.revision, complete && !saved.gaps ? revision : undefined);
    }),
    {
      examples: [
        [
          {
            older: [99_400],
            gap: false,
            position: 0,
            partial: "  ",
            newer: true,
            outOfRoom: false,
          },
        ],
      ],
    },
  );
});
