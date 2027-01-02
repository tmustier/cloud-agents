import { describe, expect, it } from "vite-plus/test";
import {
  answerRoom,
  bytesOf,
  fitsIn,
  headBytes,
  partsThatFit,
  roomAfter,
} from "../src/answer-room.ts";
import { transcriptPage } from "../src/transcript-page.ts";

const agy = answerRoom("antigravity");
const pi = answerRoom("anthropic");

describe("the room for one answer", () => {
  it("is under what agy keeps whole on Antigravity, and under Pi's limit elsewhere", () => {
    expect(agy.bytes).toBeLessThan(10_240);
    expect(pi.bytes).toBeLessThan(50 * 1024);
    expect(pi.lines).toBeLessThan(2000);
    expect(answerRoom(undefined)).toEqual(pi);
  });

  it("counts bytes, not characters", () => {
    expect(bytesOf("🪴")).toBe(4);
    expect(headBytes("ab🪴c", 5)).toBe("ab");
    expect(headBytes("ab🪴c", 6)).toBe("ab🪴");
    expect(fitsIn("é".repeat(5000), agy)).toBe(false);
    expect(fitsIn("e".repeat(5000), agy)).toBe(true);
  });

  it("takes parts in order, keeping room for a note when some are left out", () => {
    const room = { bytes: 100, lines: 100 };
    const note = { bytes: 30, lines: 1 };
    expect(partsThatFit(["a".repeat(40), "b".repeat(40)], room, note)).toBe(2);
    expect(partsThatFit(["a".repeat(40), "b".repeat(40), "c"], room, note)).toBe(1);
    expect(partsThatFit(["a".repeat(101)], room, note)).toBe(0);
    expect(roomAfter("abc", room)).toEqual({ bytes: 96, lines: 99 });
  });
});

describe("a page of a transcript", () => {
  const lines = Array.from({ length: 300 }, (_, i) => ({
    role: i % 2 === 0 ? "tool result" : "assistant",
    text: `${i} `.repeat(i % 7 === 0 ? 3000 : 40),
    at: Date.UTC(2027, 0, 2, 0, 0, i),
  }));

  it.each([
    ["Antigravity", agy],
    ["Pi", pi],
  ])("fits in one answer on %s and says where the next one starts", (_, room) => {
    const page = transcriptPage("a1", lines, undefined, undefined, room);
    expect(fitsIn(page, room)).toBe(true);
    const next = Number(/next from=(\d+)\)$/.exec(page)?.[1]);
    expect(next).toBeGreaterThan(1);
    expect(page).toContain(`showing 0–${next - 1}.`);
    expect(page).toContain(`[${next - 1}] `);
    expect(page).not.toContain(`[${next}] `);
    const after = transcriptPage("a1", lines, next, undefined, room);
    expect(after).toContain(`showing ${next}–`);
  });

  it("cuts long lines to a quarter of the room, so that a page holds a few", () => {
    const page = transcriptPage("a1", lines, 0, 3, agy);
    expect(page).toContain(`… (${lines[0]?.text.length} chars)`);
    expect(page).toContain("[2] ");
    expect(page).toContain("(297 more lines; next from=3)");
  });

  it("reads the end with a negative from, as before", () => {
    const page = transcriptPage("a1", lines, -2, undefined, pi);
    expect(page).toContain("showing 298–299.");
    expect(page).not.toContain("next from");
  });

  it("shows the start of a line that doesn't fit on its own", () => {
    const one = [{ role: "user", text: "🪴".repeat(20_000) }];
    const page = transcriptPage("a1", one, 0, 1, { bytes: 500, lines: 10 });
    expect(bytesOf(page)).toBeLessThanOrEqual(500);
    expect(page.isWellFormed()).toBe(true);
    expect(page).toContain("showing 0–0.");
  });
});
