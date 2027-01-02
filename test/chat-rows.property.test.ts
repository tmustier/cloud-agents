import { deepStrictEqual, equal } from "node:assert/strict";
import { it } from "vite-plus/test";
import {
  didOf,
  expandedCall,
  prepareTurns,
  rowsOf,
  withTurns,
} from "../clients/pi-roam/shared/chat-model.ts";
import type { Shown, Turn } from "../clients/pi-roam/shared/chat-model.ts";
import { IDLE } from "../src/timeline.ts";
import type { TimelineEntry, TimelineLive, TimelinePart } from "../src/timeline.ts";
import { fc } from "./property.ts";

const text = (words: string) => ({ type: "text" as const, text: words });
const call = (name: string, callId: string) => ({
  type: "tool_call" as const,
  name,
  callId,
  arguments: {},
});
const turn = fc.record({
  from: fc.constantFrom("ada", "lee", "agent", "child_result", "schedule"),
  work: fc.array(
    fc.constantFrom(
      "draft",
      "call",
      "refused",
      "error",
      "summary",
      "reset",
      "picture",
      "sent back",
    ),
    { maxLength: 5 },
  ),
  end: fc.constantFrom("answer", "many parts", "NO_REPLY", "failed", "stopped", "cut"),
});

function keys(rows: ReadonlyArray<Shown | Turn>) {
  const result = rows.map(({ key }) => key);
  equal(new Set(result).size, rows.length);
  for (const row of rows) {
    if (row.kind === "turn") {
      keys(row.rows);
    } else if (row.kind === "steps") {
      equal(new Set(row.steps.map(({ key }) => key)).size, row.steps.length);
    }
  }
  return result;
}

const reason = (words: string) =>
  `Your owner did not approve this, so it was not run. They said: ${words}`;
const names = new Map([
  ["ada", "Ada"],
  ["lee", "Lee"],
  ["bird", "Bird"],
]);

const live = (more: string): TimelineLive => ({
  ...IDLE,
  busy: true,
  partial: [text(`Answering${more}`)],
  tools: [{ callId: "c", name: "read", status: "running", output: `Output${more}` }],
});

it("folding leaves messages, card replies, pictures, drafts and final answers in view, with the same keys through live redraws", async () => {
  await fc.assert(
    fc.property(fc.array(turn), fc.nat(), fc.nat(), fc.string(), (turns, start, cut, suffix) => {
      const entries: Array<TimelineEntry> = [];
      const visible: Array<string> = [];
      const interruptions: Array<string> = [];
      const pictures: Array<number> = [];
      function add(
        role: TimelineEntry["role"],
        parts: Array<TimelinePart>,
        more: Partial<TimelineEntry> = {},
      ) {
        const id = entries.length * 2 + 1;
        entries.push({ id, role, parts, at: id * 1000, ...more });
        return id;
      }
      for (const { from, work, end } of turns) {
        const prompt = `Question ${entries.length}`;
        const source = from === "ada" || from === "lee" ? "user" : from;
        const prefix =
          from === "agent"
            ? "[source=agent author=Bird requester=bird]\n\n"
            : from === "child_result"
              ? 'Child agent "Bird" (bird) finished operation run:\n\n'
              : "";
        add("user", [text(prefix + prompt)], { source, author: from });
        visible.push(prompt);
        for (const kind of work) {
          const draft = `A draft:\n\nLetter ${entries.length}`;
          if (kind === "error") {
            add("assistant", [], { error: "Busy" });
          } else if (kind === "summary" || kind === "reset") {
            add(kind, []);
          } else if (kind === "sent back") {
            add("assistant", [text(draft)]);
            add("user", [text("Try that again")], { source: "check" });
          } else {
            const name = kind === "refused" ? "mail__send" : "read";
            if (kind === "draft") {
              visible.push(draft);
            }
            add("assistant", [
              text(kind === "draft" ? draft : "Checking."),
              { type: "thinking", text: "Where?" },
              call(name, "c"),
            ]);
            const words = `Not yet ${entries.length}`;
            const refused = kind === "refused";
            const result = add("tool", [
              {
                type: "tool_result",
                name,
                callId: "c",
                text: refused ? reason(words) : "Done",
                isError: refused,
                ...(kind === "picture" && { images: [0, 1] }),
              },
            ]);
            if (kind === "picture") {
              pictures.push(result, result);
            }
            if (refused) {
              visible.push(words);
            }
          }
        }
        if (end === "failed") {
          add("assistant", [], { error: "No response" });
        } else {
          const answer =
            end === "NO_REPLY"
              ? [end]
              : end === "many parts"
                ? ["One", "Two"]
                : [`Answer ${entries.length}`];
          add("assistant", answer.map(text), { cut: end === "cut" || end === "stopped" });
          if (end !== "NO_REPLY") {
            visible.push(...answer);
          }
          if (end === "cut") {
            interruptions.push(...answer);
          }
          if (end === "stopped") {
            add("user", [], { source: "stopped" });
          }
        }
      }
      const folded = withTurns(rowsOf(entries, IDLE, names, "lee", "ada"), false);
      keys(folded);
      deepStrictEqual(
        folded.flatMap((row) => {
          if (row.kind === "answer" || row.kind === "message" || row.kind === "report") {
            return [row.text];
          }
          return row.kind === "event" && row.from !== "Run" ? [row.title] : [];
        }),
        visible,
      );
      deepStrictEqual(
        folded.flatMap((row) =>
          row.kind === "made" ? row.pictures.map(({ entry }) => entry) : [],
        ),
        pictures,
      );

      deepStrictEqual(
        folded.flatMap((row) => (row.kind === "answer" && row.cut ? [row.text] : [])),
        interruptions,
      );
      const to = cut % (entries.length + 1);
      const window = entries.slice(start % (to + 1), to);
      const draw = prepareTurns(window, names, "lee", "ada");
      const check = (state: TimelineLive, open: boolean) => {
        const actual = draw(state, open);
        deepStrictEqual(actual, withTurns(rowsOf(window, state, names, "lee", "ada"), open));
        return keys(actual);
      };
      const first = check(live(""), true);
      deepStrictEqual(check(live(suffix), true), first);
      check(IDLE, false);
      deepStrictEqual(check(live(""), true), first);
    }),
  );
});

const task = fc.record({
  name: fc.constantFrom(
    "bash",
    "read",
    "edit",
    "write",
    "library__find",
    "constructor",
    "__proto__",
  ),
  status: fc.constantFrom("done", "failed", "declined", "stopped"),
  order: fc.nat(),
  argumentsClipped: fc.boolean(),
  outputClipped: fc.boolean(),
});

it("counts each tool once and joins out-of-order results and expanded output to the right use of a call ID", async () => {
  await fc.assert(
    fc.property(
      fc.array(fc.array(task, { minLength: 1, maxLength: 4 }), { minLength: 1, maxLength: 4 }),
      (batches) => {
        const entries: Array<TimelineEntry> = [];
        const full: Array<TimelineEntry> = [];
        const expected: Array<ReadonlyArray<string | number>> = [];
        const calls = batches.flat();
        const ran = calls.filter(({ name }) => name === "bash").length;
        const read = calls.filter(({ name }) => name === "read").length;
        const edited = calls.filter(({ name }) => name === "write" || name === "edit").length;
        const failed = calls.filter(({ status }) => status === "failed").length;
        const used = calls.length - ran - read - edited;
        for (const batch of batches) {
          const id = entries.length + 1;
          const requests = batch.map(({ name }, i) => ({
            ...call(name, `c${i}`),
            arguments: { path: `path-${id}-${i}` },
          }));
          full.push({ id, role: "assistant", parts: requests });
          entries.push({
            id,
            role: "assistant",
            parts: requests.map((part, i) =>
              batch[i]?.argumentsClipped
                ? { ...part, arguments: { path: "…" }, clipped: true }
                : part,
            ),
          });
          const order = batch.toSorted((a, b) => a.order - b.order);
          for (const [i, item] of batch.entries()) {
            const { name, status } = item;
            const result = id + 1 + order.indexOf(item);
            const output = `output-${id}-${i}`;
            const words =
              status === "stopped"
                ? `${output}\n[error] Tool ${name} was aborted`
                : status === "declined"
                  ? reason(output)
                  : output;
            const part = {
              type: "tool_result" as const,
              name,
              callId: `c${i}`,
              text: words,
              isError: status !== "done",
            };
            full.push({ id: result, role: "tool", parts: [part] });
            entries.push({
              id: result,
              role: "tool",
              parts: [
                item.outputClipped
                  ? { ...part, text: words.replace(output, "…"), clipped: true }
                  : part,
              ],
            });
            expected.push([name, status, `path-${id}-${i}`, result, words]);
          }
        }
        const steps = rowsOf(
          entries.sort((a, b) => a.id - b.id),
          IDLE,
        ).filter((row) => row.kind === "call");
        deepStrictEqual(
          steps.map((step) => {
            const shown = expandedCall(step, full.toReversed());
            deepStrictEqual(shown.clippedIn, []);
            return [
              shown.name,
              shown.status,
              shown.arguments["path"],
              shown.resultEntry,
              shown.output,
            ];
          }),
          expected,
        );
        deepStrictEqual(didOf(steps), { scripts: 0, ran, read, edited, failed, used });
      },
    ),
  );
});

it("updates a pending tool across later messages without touching an earlier use of its ID", async () => {
  await fc.assert(
    fc.property(
      fc.array(fc.constantFrom("user", "agent", "schedule", "child_result"), { minLength: 1 }),
      fc.constantFrom("pending", "running", "parked", "done"),
      fc.string(),
      (wake, status, output) => {
        const request = call("read", "r");
        const entries: Array<TimelineEntry> = [
          { id: 1, role: "assistant", parts: [request] },
          {
            id: 2,
            role: "tool",
            parts: [
              { type: "tool_result", callId: "r", name: "read", isError: false, text: "Earlier" },
            ],
          },
          { id: 3, role: "user", parts: [text("Go on")] },
          { id: 4, role: "assistant", parts: [request] },
          ...wake.map((source, i) => ({
            id: i + 5,
            role: "user" as const,
            source,
            parts: [text("News")],
          })),
        ];
        const draw = prepareTurns(entries, names);
        const ready = draw(IDLE, false);
        for (const trace of [output, `${output}!`]) {
          const state = {
            ...IDLE,
            busy: true,
            tools: [{ name: "read", callId: "r", output: trace, status }],
          };
          const rows = rowsOf(entries, state, names);
          deepStrictEqual(
            rows.flatMap((row) => (row.kind === "call" ? [[row.status, row.output]] : [])),
            [
              ["done", "Earlier"],
              [status, trace],
            ],
          );
          deepStrictEqual(draw(state, true), withTurns(rows, true));
        }
        deepStrictEqual(draw(IDLE, false), ready);
      },
    ),
  );
});
