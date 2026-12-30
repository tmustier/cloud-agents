import { expect, it } from "vite-plus/test";
import { rowsOf, withTurns } from "../clients/pi-roam/shared/chat-model.ts";
import { IDLE } from "../src/timeline.ts";
import type { TimelineEntry } from "../src/timeline.ts";
import { askedNow, shownFor } from "../web/shown.ts";
import type { Ask } from "../src/asks.ts";
import { formatShown, readAnswers, readAsks, settle, skip } from "../src/asks.ts";
import { answeredIn } from "../web/answered.ts";
import { fc } from "./property.ts";

const word = fc.constantFrom("Yes", "No", "É", "é", "ب", "__proto__", "📘", "→ Yes", "│ text");
const words = fc
  .tuple(
    word,
    fc.array(fc.tuple(fc.constantFrom(" ", "\n", "\n\n", "\r\n"), word), { maxLength: 4 }),
  )
  .map(([first, more]) => first + more.flat().join(""));
const question = fc.record({
  question: words,
  why: word,
  options: fc.tuple(
    fc.record({ label: fc.constant("Yes"), effect: word }),
    fc.constant({ label: "No" }),
  ),
  pick: fc.constantFrom("Yes", "No"),
});
const questions = fc.uniqueArray(question, {
  minLength: 1,
  maxLength: 5,
  selector: (ask) => ask.question,
});
function open(questions: ReadonlyArray<unknown>, before: ReadonlyArray<Ask> = []) {
  const found = readAsks({ questions }, before, 1);
  if (found instanceof Error) {
    throw found;
  }
  return found;
}

it("delivers the entire batch once in question order, even when a reply quotes other answers", async () => {
  await fc.assert(
    fc.property(
      questions,
      fc.array(fc.option(words, { nil: undefined }), { minLength: 1, maxLength: 5 }),
      words,
      (given, replies, first) => {
        const asks = open(given);
        const pairs = asks.flatMap(({ id, question }, index) => {
          const text = index === 0 ? first : replies[index];
          return text === undefined ? [] : [{ id, question, text }];
        });
        const answers = readAnswers(pairs.toReversed());
        if (!answers) {
          throw new Error("valid answers rejected");
        }
        const result = settle(asks, answers);
        if (!result) {
          throw new Error("open questions rejected");
        }
        expect(answeredIn(result.text).answered).toEqual(
          pairs.map(({ question, text }) => ({ question, answer: text })),
        );
        expect(result.left).toEqual(
          asks.filter((ask) => !pairs.some(({ question }) => question === ask.question)),
        );
        expect(settle(result.left, answers)).toBeUndefined();
        expect(settle(asks, [...answers, ...answers])).toBeUndefined();
      },
    ),
  );
});

it("keeps presses on identical re-asks and rejects a whole stale batch after a change, withdrawal or skip", async () => {
  await fc.assert(
    fc.property(
      questions,
      fc.nat(4),
      fc.constantFrom("why", "pick", "effect", "withdraw", "skip", "same"),
      (given, n, action) => {
        const before = open(given);
        const at = n % before.length;
        const changed = given.map((one, i) => {
          if (i !== at) {
            return one;
          }
          switch (action) {
            case "why":
              return { ...one, why: one.why + "!" };
            case "pick":
              return { ...one, pick: one.pick === "Yes" ? "No" : "Yes" };
            case "effect":
              return {
                ...one,
                options: [{ ...one.options[0], effect: "Different" }, one.options[1]],
              };
            default:
              return one;
          }
        });
        const without =
          action === "withdraw"
            ? open(given.toSpliced(at, 1), before)
            : action === "skip"
              ? skip(before, [before[at]?.id ?? ""]).left
              : before;
        const after = open(changed.toReversed(), without);
        const batch = before.map(({ id }) => ({ id, text: "Yes" }));
        expect(settle(after, batch) !== undefined).toBe(action === "same");
        for (const [i, answer] of batch.entries()) {
          expect(settle(after, [answer]) !== undefined).toBe(i !== at || action === "same");
        }
      },
    ),
  );
});

it("keeps each choice with the picture it answered even when the same question is asked again", async () => {
  await fc.assert(
    fc.property(
      word,
      fc.array(fc.constantFrom("Yes", "Yes, later", "skip"), { minLength: 2, maxLength: 6 }),
      fc.boolean(),
      (question, replies, running) => {
        const entries: Array<TimelineEntry> = [];
        const expected = new Map<number, string>();
        const skipped: Array<string> = [];
        for (const [index, reply] of replies.entries()) {
          const id = entries.length + 1;
          const callId = `ask${id}`;
          const options = ["Yes", "Yes, later"].map((label) => ({
            label,
            shows: {
              id: `${label}-${index}`,
              name: "chart.png",
              contentType: "image/png",
              size: 1,
            },
          }));
          const ask = { id: callId, question, options, at: 1 };
          const text = formatShown([ask]).join("\n");
          const answer =
            reply === "skip" ? undefined : settle([ask], [{ id: callId, text: reply }]);
          entries.push(
            {
              id,
              role: "assistant",
              parts: [{ type: "tool_call", callId, name: "ask_owner", arguments: {} }],
              at: 1,
            },
            {
              id: id + 1,
              role: "tool",
              parts: [{ type: "tool_result", callId, name: "ask_owner", text, isError: false }],
              at: 1,
            },
            { id: id + 2, role: "assistant", parts: [{ type: "text", text: "Choose." }], at: 1 },
            {
              id: id + 3,
              role: "user",
              source: "user",
              parts: [{ type: "text", text: answer?.text ?? "Next" }],
              at: 1,
            },
          );
          if (reply === "skip") {
            skipped.push(`Yes-${index}`);
          } else {
            expected.set(id + 3, `${reply}-${index}`);
          }
        }
        const rows = withTurns(rowsOf(entries, IDLE), running);
        const context = askedNow(rows, []);
        const found = new Map<number, string>();
        const left: Array<string> = [];
        for (const row of rows) {
          if (row.kind === "made") {
            for (const ask of row.asked) {
              if (!context.elsewhere.has(ask)) {
                left.push(ask.options[0]?.shows.id ?? "");
              }
            }
          }
          if (row.kind !== "message") {
            continue;
          }
          const ask = context.byAnswer.get(row.entry)?.get(question);
          const choice = answeredIn(row.text).answered[0];
          if (ask && choice) {
            found.set(row.entry, shownFor(ask, choice.answer)?.file.id ?? "");
          }
        }
        expect(found).toEqual(expected);
        expect(left).toEqual(skipped);
      },
    ),
  );
});
