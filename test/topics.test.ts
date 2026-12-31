import { describe, expect, it } from "vite-plus/test";
import { readTopics } from "../src/topics.ts";
import { answeredIn, isSavedSecret, savedAs } from "../web/answered.ts";
import { topicsLine } from "../web/topics-line.ts";

const topic = (state: "yours" | "open" | "later" | "done") => ({ title: state, state });

describe("where a conversation stands", () => {
  it("is a whole list each time, and only asked for without one", () => {
    expect(readTopics({})).toBeUndefined();
    expect(readTopics({ topics: [] })).toEqual([]);
    expect(
      readTopics({
        topics: [
          { title: " Kiln ", state: "done", note: "Booked for 2." },
          { title: "Hair", state: "later", note: "" },
        ],
      }),
    ).toEqual([
      { title: "Kiln", state: "done", note: "Booked for 2." },
      { title: "Hair", state: "later" },
    ]);
  });

  it.each([
    [[{ title: "", state: "open" }], "title is missing"],
    [[{ title: "x".repeat(61), state: "open" }], "longer than 60"],
    [[{ title: "Hair", state: "parked" }], "none of yours, open, later, done"],
    [[{ title: "Hair", state: "open", note: "x".repeat(161) }], "longer than 160"],
    [
      [
        { title: "Hair", state: "open" },
        { title: "Hair", state: "done" },
      ],
      "there twice",
    ],
  ])("refuses %j", (topics, why) => {
    expect(readTopics({ topics })).toMatchObject({ message: expect.stringContaining(why) });
  });

  it("reports the list size and each invalid row together", () => {
    const topics = Array.from({ length: 21 }, (_, i) => ({
      title: `Item ${i}`,
      state: "done",
      note: "",
    }));
    const result = readTopics({
      topics: topics.map((row, i) =>
        i === 0 ? { ...row, note: "x".repeat(161) } : i === 1 ? { ...row, state: "missing" } : row,
      ),
    });
    expect(result).toBeInstanceOf(Error);
    if (result instanceof Error) {
      expect(result.message).toContain("at most 20");
      expect(result.message).toContain('"Item 0"');
      expect(result.message).toContain('"Item 1"');
    }
  });

  it("is counted in one line", () => {
    const some = [topic("later"), topic("open"), topic("open"), topic("yours")];
    expect(topicsLine(some)).toBe("1 needs you · 2 open · 1 later");
    expect(topicsLine(some, 1)).toBe("1 needs you");
    expect(topicsLine([topic("done"), topic("open")])).toBe("1 open");
    expect(topicsLine([topic("done"), topic("done")])).toBe("All done");
  });
});

it("finds the answers in a message, and what else it says", () => {
  expect(answeredIn("Release it?\n→ Yes\n\nWhich name?\n→ Tide\nor Moon\n\nThanks")).toEqual({
    answered: [
      { question: "Release it?", answer: "Yes" },
      { question: "Which name?", answer: "Tide\nor Moon" },
    ],
    rest: "Thanks",
  });
  expect(answeredIn("a\n→b")).toEqual({ answered: [], rest: "a\n→b" });
  expect(isSavedSecret(savedAs("LIMRUN_API_KEY"))).toBe(true);
  expect(isSavedSecret("Saved as a draft")).toBe(false);
});
