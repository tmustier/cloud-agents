import { expect, it } from "vite-plus/test";
import { applyTimelineEvent, IDLE } from "../src/timeline.ts";
import type { LiveTool, TimelineLive, TimelinePart } from "../src/timeline.ts";
import { liveAppends } from "../src/timeline-view.ts";
import { fc } from "./property.ts";

const text = fc.string({ unit: "grapheme", maxLength: 6 });
const part: fc.Arbitrary<TimelinePart> = fc.oneof(
  fc.record({ type: fc.constant("text"), text }),
  fc.record({ type: fc.constant("thinking"), text }),
  fc.record({
    type: fc.constant("tool_call"),
    callId: fc.constantFrom("one", "two"),
    name: fc.constantFrom("bash", "write"),
    arguments: fc.dictionary(fc.constantFrom("command", "path", "__proto__"), text, { maxKeys: 2 }),
  }),
);
const tool: fc.Arbitrary<LiveTool> = fc.record({
  callId: fc.constantFrom("one", "two"),
  name: fc.constant("bash"),
  status: fc.constantFrom("pending", "running", "parked", "done"),
  output: text,
});
const live: fc.Arbitrary<TimelineLive> = fc.record({
  busy: fc.boolean(),
  partial: fc.array(part, { maxLength: 3 }),
  tools: fc.uniqueArray(tool, { maxLength: 2, selector: ({ callId }) => callId }),
  queued: fc.constant([]),
  compacting: fc.boolean(),
});
/** What a model does most: the same state with a little more at the end of one part. */
const grown = fc.tuple(live, text, fc.nat(2)).map(([before, more, at]) => {
  const partial = before.partial.map((one, index) =>
    index === at && one.type !== "tool_call" && "text" in one
      ? { ...one, text: one.text + more }
      : one,
  );
  return [before, { ...before, partial }] as const;
});

it("draws the same from what was added as from the whole", async () => {
  await fc.assert(
    fc.property(fc.oneof(grown, fc.tuple(live, live)), fc.boolean(), ([before, after], deltas) => {
      const append = liveAppends(before, after, deltas);
      const shown = applyTimelineEvent(
        { entries: [], live: before },
        append === undefined ? { type: "update", live: after } : { type: "update", append },
      );
      expect(shown?.live).toEqual(after);
    }),
  );
});

it("changes nothing for an update that says nothing", () => {
  expect(applyTimelineEvent({ entries: [], live: IDLE }, { type: "update" })?.live).toBe(IDLE);
});
