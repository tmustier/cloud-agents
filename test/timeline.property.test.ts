import { equal, ok } from "node:assert/strict";
import { expect, it } from "vite-plus/test";
import { applyTimelineEvent, IDLE, readTimelineEvents } from "../src/timeline.ts";
import type {
  LiveTool,
  Timeline,
  TimelineEvent,
  TimelineLive,
  TimelinePart,
} from "../src/timeline.ts";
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

function stream(events: Array<TimelineEvent>, widths: Array<number>) {
  const wire = events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(": ping\n\n");
  const bytes = new TextEncoder().encode(`${wire}data: {"type": "update", "live":`);
  return new ReadableStream<Uint8Array>({
    start(controller) {
      let from = 0;
      for (let i = 0; from < bytes.length; i++) {
        const count = widths[i % widths.length] ?? bytes.length;
        controller.enqueue(bytes.subarray(from, from + count));
        from += count;
      }
      controller.close();
    },
  });
}

it("reads the same text, argument order and tool output over any stream cuts, for both reader versions", async () => {
  const widths = fc.array(fc.integer({ min: 1, max: 500 }), { minLength: 1 });
  await fc.assert(
    fc.asyncProperty(
      tool,
      text,
      fc.constantFrom("path", "__proto__", "constructor"),
      fc.boolean(),
      widths,
      async (first, suffix, name, duplicate, chunks) => {
        const second = { ...first, callId: duplicate ? first.callId : "third", output: "other" };
        const make = (extra: string, reordered = false): TimelineLive => {
          const value = `📄${extra}`;
          return {
            ...IDLE,
            busy: true,
            tools: [{ ...first, output: first.output + extra }, second],
            partial: [
              { type: "thinking", text: `Looking${extra}` },
              { type: "text", text: `Line\n${extra}` },
              {
                type: "tool_call",
                callId: "next",
                name: "write",
                arguments: reordered
                  ? { content: "draft", [name]: value }
                  : { [name]: value, content: "draft" },
              },
            ],
          };
        };
        const more = "\n🪴" + suffix;
        const before = make("");
        const states = [
          before,
          make(more),
          make(more, true),
          { ...make(more, true), queued: [{ id: 2, text: suffix, steer: true }] },
          IDLE,
        ];
        for (const deltas of [true, false]) {
          const events: Array<TimelineEvent> = [{ type: "snapshot", entries: [], live: before }];
          for (const [i, after] of states.slice(1).entries()) {
            const previous = states[i];
            ok(previous);
            const append = liveAppends(previous, after, deltas);
            if (!deltas) {
              ok(!append?.some(({ to }) => to === "argument"));
            } else if (i === 0 && !duplicate) {
              ok(append?.some(({ to }) => to === "argument"));
            }
            events.push(
              append === undefined ? { type: "update", live: after } : { type: "update", append },
            );
          }
          let current: Timeline | undefined;
          let at = 0;
          for await (const event of readTimelineEvents(stream(events, chunks))) {
            current = applyTimelineEvent(current, event);
            equal(JSON.stringify(current?.live), JSON.stringify(states[at++]));
          }
          equal(at, states.length);
        }
      },
    ),
  );
});
