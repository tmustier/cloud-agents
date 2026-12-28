import { describe, expect, it } from "vite-plus/test";
import { asksText, readAnswers, readAsks, settle, skip } from "../src/asks.ts";
import type { Ask } from "../src/asks.ts";

const YES_NO = [{ label: "Yes", effect: "It goes out now." }, { label: "No" }];
function asks(args: unknown, before: ReadonlyArray<Ask> = [], now = 5): Array<Ask> {
  const read = readAsks(args, before, now);
  if (read instanceof Error) {
    throw read;
  }
  return read;
}

describe("questions to an agent's owner", () => {
  it("reads several, each with its options and the agent's pick", () => {
    const read = asks({
      questions: [
        { question: " Release it? ", why: "All tests pass.", options: YES_NO, pick: "Yes" },
        { question: "What shall it be called?" },
      ],
    });
    expect(read).toEqual([
      expect.objectContaining({
        question: "Release it?",
        why: "All tests pass.",
        options: YES_NO,
        pick: "Yes",
        at: 5,
      }),
      expect.objectContaining({ question: "What shall it be called?", options: [] }),
    ]);
    expect(asksText(read)).toBe(
      "**1. Release it?**\nAll tests pass.\n- Yes (my pick): It goes out now.\n- No\n\n**2. What shall it be called?**",
    );
  });

  it("says what is wrong with others", () => {
    const wrong: Array<[unknown, string]> = [
      [{}, "questions is missing"],
      [{ questions: [{}] }, "A question is missing"],
      [{ questions: [{ question: "A?", options: [{ label: "Yes" }] }] }, "2 to 5 options"],
      [{ questions: [{ question: "A?", options: YES_NO, pick: "Maybe" }] }, "pick must be"],
      [{ questions: [{ question: "A?", options: [...YES_NO, { label: "No" }] }] }, "twice"],
      [{ questions: [{ question: "A?" }, { question: "A?" }] }, "twice"],
      [{ questions: [{ question: "x".repeat(201) }] }, "longer than"],
      [{ questions: Array.from({ length: 11 }, (_, at) => ({ question: `${at}` })) }, "at most"],
    ];
    for (const [args, says] of wrong) {
      expect(() => asks(args)).toThrow(says);
    }
  });

  it("keeps a question that is asked again, and withdraws those left out", () => {
    const before = asks({ questions: [{ question: "A?" }, { question: "B?" }] });
    const after = asks({ questions: [{ question: "B?" }, { question: "C?" }] }, before);
    expect(after.map(({ question }) => question)).toEqual(["B?", "C?"]);
    expect(after[0]?.id).toBe(before[1]?.id);
    expect(asks({ questions: [] }, before)).toEqual([]);
  });

  it("rejects a press after the same question changed its meaning or any part of a batch closed", () => {
    const first = { question: "Release?", options: YES_NO, why: "To the preview.", pick: "Yes" };
    const before = asks({ questions: [first, { question: "Notify?" }] });
    const answers = before.map(({ id }) => ({ id, text: "Yes" }));
    for (const changed of [
      { ...first, why: "To everyone." },
      { ...first, options: [{ label: "Yes", effect: "Send it tomorrow." }, { label: "No" }] },
      { ...first, pick: "No" },
    ]) {
      const after = asks({ questions: [changed, { question: "Notify?" }] }, before);
      expect(after[0]?.id).not.toBe(before[0]?.id);
      expect(settle(after, answers)).toBeUndefined();
    }
    expect(settle(before.slice(1), answers)).toBeUndefined();
    expect(settle(before, [...answers, ...answers])).toBeUndefined();
    expect(asks({ questions: [first] }, before)[0]?.id).toBe(before[0]?.id);
  });

  it("brings an answer with its question, and leaves the others open", () => {
    const open = asks({ questions: [{ question: "A?" }, { question: "B?" }] });
    const [a, b] = open;
    const first = settle(open, [{ id: a?.id ?? "", text: "Yes" }]);
    expect(first).toEqual({ text: "A?\n→ Yes\n\nNot answered yet: B?", left: [b] });
    expect(settle(first?.left ?? [], [{ id: a?.id ?? "", text: "No" }])).toBeUndefined();
    expect(
      settle(
        open,
        open.map(({ id }) => ({ id, text: "Yes" })),
      ),
    ).toEqual({
      text: "A?\n→ Yes\n\nB?\n→ Yes",
      left: [],
    });
  });

  it("closes questions without an answer, and says which", () => {
    const open = asks({ questions: [{ question: "A?" }, { question: "B?" }, { question: "C?" }] });
    const ids = open.slice(0, 2).map(({ id }) => id);
    expect(skip(open, ids)).toEqual({
      left: open.slice(2),
      note: "Skipped without an answer: A? · B?",
    });
    expect(skip(open, ["gone"])).toEqual({ left: open, note: undefined });
  });

  it("takes only answers that name a question and say something", () => {
    expect(readAnswers([{ id: "a", text: " Yes " }])).toEqual([{ id: "a", text: "Yes" }]);
    for (const wrong of [undefined, [], [{ id: "a" }], [{ id: "a", text: " " }], "Yes"]) {
      expect(readAnswers(wrong)).toBeUndefined();
    }
  });
});
