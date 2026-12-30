import { deepStrictEqual, ok } from "node:assert/strict";
import { it } from "vite-plus/test";
import { withBeforePrompt, withPage, withStepPage } from "../clients/pi-roam/chat-model.ts";
import { earlierContext, earlierContextOf } from "../src/earlier-context.ts";
import type { Known, TimelineEntry, TimelinePage } from "../src/timeline.ts";
import { toTimelineEntries, toTimelinePage } from "../src/timeline-view.ts";
import { endOf } from "../web/kept.ts";
import { fc } from "./property.ts";

type RecordOfChat = Parameters<typeof toTimelineEntries>[0][number];

const groups = fc.constantFrom(
  ["user", "tool", "tool"],
  ["user", "answer"],
  ["agent", "tool", "answer"],
  ["child_result", "tool"],
  ["schedule", "answer"],
  ["webhook"],
  ["hidden", "hidden"],
  ["summary", "reset"],
  ["stopped", "withdrawn"],
  ["tool", "hidden", "tool", "answer"],
);
type History = { helper: boolean; turns: Array<ReadonlyArray<string>>; stride: number };
const history: fc.Arbitrary<History> = fc.record({
  helper: fc.boolean(),
  turns: fc.array(groups, { maxLength: 12 }),
  stride: fc.integer({ min: 1, max: 4 }),
});

function records({ helper, turns, stride }: History): Array<RecordOfChat> {
  return [helper ? "agent" : "user", ...turns.flat()].map((source, index): RecordOfChat => {
    const id = index * stride + 1;
    const timestamp = 10_000 - index;
    const content = [{ type: "text" as const, text: `${source} ${id}` }];
    switch (source) {
      case "hidden":
        return { id, kind: "pi.system" };
      case "summary":
        return { id, kind: "pi.compaction" };
      case "reset":
        return { id, kind: "pi.reset" };
      case "stopped":
        return { id, kind: "cloud.stopped", data: { at: timestamp } };
      case "withdrawn":
        return { id, kind: "cloud.withdrawn", data: { source: "user", text: `wait ${id}` } };
      case "tool":
        return {
          id,
          kind: "pi.tool_result",
          model: [
            {
              role: "toolResult",
              toolName: "read",
              toolCallId: `c${id}`,
              isError: false,
              content,
              timestamp,
            },
          ],
        };
      case "answer":
        return {
          id,
          kind: "pi.assistant",
          model: [
            {
              role: "assistant",
              provider: "anthropic",
              api: "anthropic-messages",
              model: "small",
              stopReason: "stop",
              content,
              timestamp,
              usage: {
                input: 10,
                cacheRead: 1,
                cacheWrite: 0,
                output: 2,
                totalTokens: 13,
                cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
              },
            },
          ],
        };
      default:
        return {
          id,
          kind: "cloud.message",
          data: { source },
          model: [{ role: "user", content, timestamp }],
        };
    }
  });
}

async function* stream(entries: ReadonlyArray<TimelineEntry>) {
  yield* entries;
}

const newTurn = (entry: TimelineEntry) =>
  ["user", "agent", "schedule", "webhook"].includes(entry.source ?? "");

function journal(input: History) {
  const raw = records(input);
  const all = toTimelineEntries(raw);
  deepStrictEqual(
    all.map(({ id }) => id),
    raw.filter(({ kind }) => kind !== "pi.system").map(({ id }) => id),
  );
  const page = async (through: number, count: number): Promise<TimelinePage> => {
    const older = raw.filter(({ id }) => id <= through);
    const result = toTimelinePage(older.reverse(), count);
    const { earlier } = result;
    if (earlier === undefined) {
      return result;
    }
    const before = all.filter(({ id }) => id <= earlier);
    const first = result.entries[0];
    const context = await earlierContext(
      first,
      earlier,
      input.helper,
      stream(all),
      stream(before.toReversed()),
    );
    deepStrictEqual(earlierContextOf(before, first, input.helper), context);
    return { ...result, ...context };
  };
  const check = (known: Known) => {
    const { earlier = 0, gaps = [], prompt, opening, beforePrompt = 0 } = known;
    const visible = all.filter(
      ({ id }) => id > earlier && !gaps.some(({ after, through }) => id > after && id <= through),
    );
    deepStrictEqual(known.entries, visible);
    for (const { after, through } of gaps) {
      ok(through > after && known.entries.some(({ id }) => id === after));
    }
    if (earlier > 0) {
      deepStrictEqual(opening ?? prompt, all[0]);
      const lastWake = all.findLast((entry) => entry.id <= earlier && newTurn(entry));
      const cut = known.entries[0] === undefined || !newTurn(known.entries[0]);
      const person = lastWake?.source === "user" || (input.helper && lastWake?.source === "agent");
      deepStrictEqual(prompt, cut && person ? lastWake : undefined);
      if (prompt !== undefined) {
        ok(beforePrompt < prompt.id);
        deepStrictEqual(
          all.filter(({ id }) => id > beforePrompt && id <= prompt.id),
          [prompt],
        );
      }
    }
  };
  return { all, raw, page, check };
}

const size = fc.integer({ min: 1, max: 6 });
const move = fc.record({ size, which: fc.nat(8) });

const remaining = ({ earlier = 0, gaps = [] }: Known) =>
  gaps.reduce((left, gap) => left + gap.through - gap.after, earlier);

async function readEarlier(
  book: ReturnType<typeof journal>,
  known: Known,
  { size, which }: { size: number; which: number },
): Promise<Known> {
  const { earlier, beforePrompt, prompt, gaps = [] } = known;
  const gap = gaps[which % (gaps.length + (earlier === undefined ? 0 : 2))];
  if (gap !== undefined) {
    return withStepPage(known, await book.page(gap.through, size), gap);
  }
  if (earlier === undefined) {
    return known;
  }
  if (prompt === undefined) {
    return withPage(known, await book.page(earlier, size));
  }
  if (beforePrompt !== undefined && (which % 2 === 0 || earlier === prompt.id)) {
    return withBeforePrompt(known, await book.page(beforePrompt, size));
  }
  return withStepPage(known, await book.page(earlier, size));
}

it("can read every entry once, loading earlier messages and skipped steps in any order, even after the device trims them", async () => {
  await fc.assert(
    fc.asyncProperty(
      history,
      size,
      fc.array(move),
      fc.option(fc.nat(20)),
      async (input, first, moves, trim) => {
        const book = journal(input);
        let known: Known = await book.page(Infinity, first);
        book.check(known);
        let at = 0;
        do {
          if (trim !== null && at === Math.floor(moves.length / 2)) {
            const keep = 1 + (trim % Math.max(known.entries.length, 1));
            const room = JSON.stringify(known.entries.slice(-keep)).length;
            known = endOf(known, 100_000 - room);
            book.check(known);
          }
          const left = remaining(known);
          if (left > 0) {
            known = await readEarlier(book, known, moves[at] ?? { size: first, which: 0 });
            ok(remaining(known) < left, "A page didn't advance");
            book.check(known);
          }
          at++;
        } while (remaining(known) > 0 || at < moves.length);
        deepStrictEqual(known.entries, book.all);
      },
    ),
    {
      examples: [
        [
          {
            helper: false,
            turns: [
              ["hidden", "hidden"],
              ["user", "tool", "tool"],
            ],
            stride: 1,
          },
          3,
          [{ size: 1, which: 0 }],
          null,
        ],
        [
          {
            helper: false,
            turns: [
              ["user", "answer"],
              ["user", "tool", "tool"],
            ],
            stride: 1,
          },
          2,
          [],
          0,
        ],
      ],
    },
  );
});
