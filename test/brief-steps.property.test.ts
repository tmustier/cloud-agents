import type { EntryRecord } from "@earendil-works/pi-durable";
import { deepStrictEqual, ok } from "node:assert/strict";
import { expect, it } from "vite-plus/test";
import { detailedCall, rowsOf } from "../clients/pi-roam/shared/chat-model.ts";
import type { Row } from "../clients/pi-roam/shared/chat-model.ts";
import { IDLE } from "../src/timeline.ts";
import type { TimelineEntry } from "../src/timeline.ts";
import { TimelineFeed, toTimelineEntries, toTimelinePage } from "../src/timeline-view.ts";
import { StepDetails } from "../web/step-details.ts";
import { briefEntries, callsOf, traceOf } from "../web/trace.ts";
import { fc } from "./property.ts";

type Source = Pick<EntryRecord, "kind" | "model" | "data"> & { id: number };

const usage = {
  input: 0,
  output: 0,
  cacheRead: 0,
  cacheWrite: 0,
  totalTokens: 0,
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
};

/** Long enough to be left out of a line, to be shortened when opened, or neither. */
const words = fc.oneof(
  fc.string({ maxLength: 40 }),
  fc
    .constantFrom(300, 301, 7999, 8001, 20_000)
    .map((length) => "words of it ".repeat(2000).slice(0, length)),
);
const ends = fc.constantFrom(
  "",
  "\n\n<harness>\n[error] Command exited with code 1\n</harness>",
  "<harness>\n[error] Tool bash was aborted\n</harness>",
);
const call = fc.record({
  name: fc.constantFrom("bash", "read", "edit", "write", "send_file", "ask_owner", "mail__send"),
  arguments: fc
    .dictionary(fc.constantFrom("path", "command", "content", "note", "doing"), words, {
      maxKeys: 3,
    })
    .map((given): Record<string, string> => given),
  text: words,
  end: ends,
  isDeclined: fc.boolean(),
  patch: fc.option(words, { nil: undefined }),
  isAnswered: fc.boolean(),
});
const step = fc.record({ thought: words, calls: fc.array(call, { maxLength: 4 }) });

function sourcesOf(steps: ReadonlyArray<typeof step extends fc.Arbitrary<infer T> ? T : never>) {
  return steps.flatMap(({ thought, calls }, at): Array<Source> => {
    const id = at * 2 + 1;
    return [
      {
        id,
        kind: "pi.assistant",
        model: [
          {
            role: "assistant",
            api: "anthropic-messages",
            provider: "anthropic",
            model: "small",
            stopReason: "toolUse",
            timestamp: id,
            usage,
            content: [
              { type: "thinking", thinking: thought },
              ...calls.map((one, index) => ({
                type: "toolCall" as const,
                id: `${id}-${index}`,
                name: one.name,
                arguments: one.arguments,
              })),
            ],
          },
        ],
      },
      {
        id: id + 1,
        kind: "pi.tool_result",
        model: calls.flatMap((one, index) => {
          const declined = `Your owner did not approve this, so it was not run. They said: ${one.text}`;
          return one.isAnswered
            ? [
                {
                  role: "toolResult" as const,
                  toolCallId: `${id}-${index}`,
                  toolName: one.name,
                  content: [
                    { type: "text" as const, text: one.isDeclined ? declined : one.text + one.end },
                  ],
                  isError: one.isDeclined || one.end !== "",
                  timestamp: id,
                  ...(one.patch !== undefined && { details: { patch: one.patch } }),
                },
              ]
            : [];
        }),
      },
    ];
  });
}

const withoutFacts = (row: Row) => {
  if (row.kind !== "call") {
    return row;
  }
  const { facts: _, ...rest } = row;
  return { ...rest, clippedIn: rest.clippedIn.toSorted((a, b) => a - b) };
};

function opened(row: Row, found: ReadonlyMap<number, TimelineEntry>): Row {
  if (row.kind === "thought" && row.briefIn !== undefined) {
    const { briefIn, ...rest } = row;
    const part = found.get(briefIn.entry)?.parts[briefIn.part];
    ok(part?.type === "thinking");
    return { ...rest, text: part.text };
  }
  return row.kind === "call" ? detailedCall(row, found) : row;
}

it("a step that is opened has all that a chat with everything in it shows, and its line needs none of that", async () => {
  await fc.assert(
    fc.asyncProperty(fc.array(step, { minLength: 1, maxLength: 5 }), async (steps) => {
      const sources = sourcesOf(steps);
      const all = rowsOf(toTimelineEntries(sources), IDLE);
      const lines = rowsOf(toTimelineEntries(sources, "brief"), IDLE);
      deepStrictEqual(
        lines.map(({ kind, key }) => [kind, key]),
        all.map(({ kind, key }) => [kind, key]),
      );
      const asked: Array<ReadonlyArray<number>> = [];
      const details = new StepDetails("one", async (_agent, ids) => {
        asked.push(ids);
        return toTimelineEntries(sources.filter(({ id }) => ids.includes(id)));
      });
      const trace = traceOf(lines.filter((row) => row.kind === "call" || row.kind === "thought"));
      await Promise.all(trace.map((line) => details.load(briefEntries(line))));
      ok(asked.length <= 1);
      deepStrictEqual(
        lines.map((row) => withoutFacts(opened(row, details.found()))),
        all.map((row) => withoutFacts(opened(row, new Map()))),
      );
      for (const [index, row] of lines.entries()) {
        const whole = all[index];
        if (row.kind === "call" && whole?.kind === "call") {
          deepStrictEqual(row.status, whole.status);
        }
      }
    }),
  );
});

it("a chat's steps take little of it, however much they read and wrote", async () => {
  await fc.assert(
    fc.property(fc.array(step, { maxLength: 5 }), (steps) => {
      const quiet = steps.map((one) => ({
        ...one,
        calls: one.calls.filter(
          ({ name, isDeclined }) => !isDeclined && name !== "send_file" && name !== "ask_owner",
        ),
      }));
      for (const entry of toTimelineEntries(sourcesOf(quiet), "brief")) {
        ok(JSON.stringify(entry).length < 400 + 1400 * Math.max(1, entry.parts.length) * 2);
      }
    }),
  );
});

it("a result that arrives by itself, or begins a page, is read with the command it answers", () => {
  const sources = sourcesOf([
    {
      thought: "",
      calls: [
        {
          name: "bash",
          arguments: { command: "git push" },
          text: "   1a2b3c4..5d6e7f8  main -> main",
          end: "",
          isDeclined: false,
          patch: undefined,
          isAnswered: true,
        },
      ],
    },
  ]);
  const [asked] = sources;
  ok(asked !== undefined);
  const feed = new TimelineFeed(false, "brief");
  feed.snapshot({ entries: [asked], docs: {} });
  const update = feed.next({ entries: sources, docs: {} });
  const outcomes = [{ verb: "pushed", data: [{ text: "main" }], tone: "success" }];
  expect(update).toMatchObject({ entries: [{ parts: [{ facts: { outcomes } }] }] });
  const page = toTimelinePage(sources.toReversed(), 1, "brief");
  expect(page.entries).toMatchObject([{ parts: [{ facts: { outcomes } }] }]);
});

it("a trace has every step once and in order, and joins only reads and repeats", async () => {
  await fc.assert(
    fc.property(fc.array(step, { maxLength: 6 }), (steps) => {
      const rows = rowsOf(toTimelineEntries(sourcesOf(steps), "brief"), IDLE).filter(
        (row) => row.kind === "call" || row.kind === "thought",
      );
      const trace = traceOf(rows);
      deepStrictEqual(
        trace.flatMap((line) => [...(line.kind === "thoughts" ? line.thoughts : callsOf(line))]),
        rows,
      );
      deepStrictEqual(new Set(trace.map(({ key }) => key)).size, trace.length);
      for (const line of trace) {
        if (line.kind === "reads" || line.kind === "same") {
          ok(line.calls.length > 1);
          ok(line.calls.every(({ status }) => status === "done"));
        }
      }
    }),
  );
});
