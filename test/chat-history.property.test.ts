import { deepStrictEqual, ok } from "node:assert/strict";
import { it } from "vite-plus/test";
import { withBeforePrompt, withPage, withStepPage } from "../clients/pi-roam/shared/chat-model.ts";
import { earlierContext, earlierContextOf } from "../src/earlier-context.ts";
import { applyTimelineEvent, IDLE } from "../src/timeline.ts";
import type { Known, Timeline, TimelineEntry, TimelinePage } from "../src/timeline.ts";
import {
  readTimelineCursor,
  TimelineFeed,
  toTimelineEntries,
  toTimelinePage,
} from "../src/timeline-view.ts";
import { chatFrom, endOf } from "../web/kept.ts";
import { fc } from "./property.ts";

type RecordOfChat = Parameters<typeof toTimelineEntries>[0][number];

const twoSteps = ["user", "tool", "tool"] as const;
const hidden = ["hidden", "hidden"] as const;
const groups = fc.constantFrom(
  twoSteps,
  ["user", "answer"],
  ["agent", "tool", "answer"],
  ["child_result", "tool"],
  ["schedule", "answer"],
  ["webhook"],
  hidden,
  ["summary", "reset"],
  ["stopped", "withdrawn"],
  ["tool", "hidden", "tool", "answer"],
);
type History = { helper: boolean; turns: Array<ReadonlyArray<string>>; stride: number };
const short = (...turns: Array<ReadonlyArray<string>>): History => ({
  helper: false,
  turns,
  stride: 1,
});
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
        [short(hidden, twoSteps), 3, [{ size: 1, which: 0 }], null],
        [short(["user", "answer"], twoSteps), 2, [], 0],
        [
          short(twoSteps),
          1,
          [
            { size: 1, which: 0 },
            { size: 1, which: 0 },
          ],
          0,
        ],
      ],
    },
  );
});

it("keeps loaded messages on reconnect, retires gaps the new window filled and forgets old projections on a build change", async () => {
  await fc.assert(
    fc.asyncProperty(
      history,
      size,
      fc.array(move),
      size,
      groups,
      async (input, first, moves, extra, incoming) => {
        const book = journal(input);
        const revision = "one";
        const active: Timeline = { ...(await book.page(Infinity, first)), live: IDLE, revision };
        let known: Known = active;
        for (const action of moves) {
          known = await readEarlier(book, known, action);
        }
        const before = { timeline: active, known };
        const continued = journal({ ...input, turns: [...input.turns, incoming] });
        const timeline = applyTimelineEvent(active, {
          type: "update",
          entries: continued.all.slice(book.all.length),
        });
        ok(timeline);
        continued.check(chatFrom(timeline, before).known);
        const fresh = await book.page(Infinity, first + extra);
        for (const build of [revision, "two"]) {
          const snapshot = { ...fresh, type: "snapshot" as const, revision: build, live: IDLE };
          const latest = applyTimelineEvent(active, snapshot);
          ok(latest);
          const shown = chatFrom(latest, before);
          book.check(shown.known);
          const entries = build === revision ? [...known.entries, ...fresh.entries] : fresh.entries;
          const visible = new Set(entries.map(({ id }) => id));
          deepStrictEqual(
            shown.known.entries,
            book.all.filter(({ id }) => visible.has(id)),
          );
          if (build !== revision) {
            deepStrictEqual(shown.known, fresh);
          }
        }
      },
    ),
    {
      examples: [
        [short(twoSteps), 1, [{ size: 1, which: 0 }], 1, twoSteps],
        [short(twoSteps, hidden), 1, [{ size: 1, which: 0 }], 1, twoSteps],
        [short(twoSteps, hidden), 1, [{ size: 1, which: 3 }], 1, twoSteps],
      ],
    },
  );
});

it("replays a stream, a resumed stream and a fresh snapshot identically, including across invisible cursors", async () => {
  await fc.assert(
    fc.property(history, size, fc.nat(50), fc.boolean(), (input, count, cut, deltas) => {
      const { all, raw } = journal(input);
      const end = 1 + (cut % raw.length);
      const prefix = raw.slice(0, end);
      const docs = { "pi.inbox": { items: [{ id: 1, mode: "steer", content: "still waiting" }] } };
      const revision = "release + 1";
      const feed = new TimelineFeed(deltas);
      const start = applyTimelineEvent(undefined, {
        ...feed.snapshot({ entries: prefix, docs }),
        revision,
      });
      const id = start?.entries.at(-1)?.id;
      ok(id !== undefined);
      const cursor = readTimelineCursor(new URLSearchParams({ after: String(id), revision }));
      ok(cursor);
      const resume = new TimelineFeed(deltas);
      const after = cursor.from - 1;
      const from = raw.filter((entry) => entry.id >= cursor.from);
      const resumed = {
        ...resume.snapshot({ entries: from.slice(0, count), before: after, docs: {} }, after),
        revision,
      };
      const state = applyTimelineEvent(start, resumed);
      ok(state);
      deepStrictEqual(applyTimelineEvent(undefined, resumed), undefined);
      deepStrictEqual(applyTimelineEvent({ ...state, revision: "other" }, resumed), undefined);
      if (resumed.entries.length > 0) {
        deepStrictEqual(applyTimelineEvent(state, resumed), undefined);
      }
      const expected = { entries: all, live: IDLE, revision };
      const next = resume.next({ entries: from, before: after, docs: {} });
      deepStrictEqual(next === undefined ? state : applyTimelineEvent(state, next), expected);
      let current = start;
      for (let pos = end; pos <= raw.length; pos += count) {
        const view = { entries: raw.slice(pos, pos + count), before: raw[pos - 1]?.id, docs: {} };
        const event = feed.next(view);
        current = event === undefined ? current : applyTimelineEvent(current, event);
        if (event?.entries !== undefined) {
          deepStrictEqual(
            applyTimelineEvent(current, { type: "update", entries: event.entries }),
            current,
          );
        }
      }
      deepStrictEqual(current, expected);
      const before = prefix.filter((record) => record.id <= id).at(-count)?.id;
      const reconnect = new TimelineFeed().snapshot({
        entries: raw.filter(({ id }) => id > (before ?? 0)),
        before,
        docs: {},
      });
      deepStrictEqual(applyTimelineEvent(start, { ...reconnect, revision }), expected);
      const rebuilt = { ...reconnect, revision: "other" };
      deepStrictEqual(applyTimelineEvent(start, rebuilt), applyTimelineEvent(undefined, rebuilt));
    }),
  );
});
