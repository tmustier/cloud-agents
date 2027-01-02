import { describe, expect, it } from "vite-plus/test";
import { askView, editsText } from "../src/ask-view.ts";
import {
  editsIn,
  HOW_OWNER_DECIDES,
  sectionText,
  weeklyTask,
  withEdits,
} from "../src/how-owner-decides.ts";
import type { Edit } from "../src/how-owner-decides.ts";
import { MAX_INSTRUCTIONS } from "../src/instructions.ts";

const TEXT = `- **Finish it.** "we should release by default"
- **Show it.** "wherever they can show pics/video they should"`;

describe("the text about how an owner decides", () => {
  it("reaches an agent with what it is, and not at all while empty", () => {
    expect(sectionText(undefined)).toBeUndefined();
    expect(sectionText("  \n")).toBeUndefined();
    const shown = sectionText(`\n${TEXT}\n`);
    expect(shown?.endsWith(`\n\n${TEXT}`)).toBe(true);
    expect(shown).toMatch(/observations and not rules/);
  });

  it("adds at the end, replaces in place and removes a line without a gap", () => {
    expect(withEdits("", [{ new: "- **First.**" }])).toBe("- **First.**");
    expect(withEdits(TEXT, [{ new: "- **Third.**" }])).toBe(`${TEXT}\n- **Third.**`);
    expect(withEdits(TEXT, [{ old: '"we should release by default"', new: '"yes release"' }])).toBe(
      TEXT.replace('"we should release by default"', '"yes release"'),
    );
    expect(withEdits(TEXT, [{ old: TEXT.split("\n")[0] ?? "" }])).toBe(TEXT.split("\n")[1]);
    expect(withEdits(TEXT, [{ old: TEXT.split("\n")[1] ?? "" }])).toBe(TEXT.split("\n")[0]);
  });

  it("makes several edits in order, each on what the one before left", () => {
    expect(
      withEdits(TEXT, [
        { new: "- **Third.**" },
        { old: "- **Third.**", new: "- **Third, reworded.**" },
      ]),
    ).toBe(`${TEXT}\n- **Third, reworded.**`);
  });

  it("changes nothing when what it should replace isn't there once", () => {
    expect(withEdits(TEXT, [{ old: "- **Gone.**", new: "x" }])).toBeInstanceOf(Error);
    expect(withEdits(TEXT, [{ old: "**", new: "x" }])).toBeInstanceOf(Error);
    expect(withEdits(TEXT, [{ new: "x".repeat(MAX_INSTRUCTIONS) }])).toBeInstanceOf(Error);
  });

  it("reads edits only in the shape the tool asks for", () => {
    expect(editsIn({})).toBeUndefined();
    expect(editsIn({ edits: [] })).toBeInstanceOf(Error);
    expect(editsIn({ edits: "all of it" })).toBeInstanceOf(Error);
    expect(editsIn({ edits: [{ old: 1 }] })).toBeInstanceOf(Error);
    expect(editsIn({ edits: [{ old: " ", new: "" }] })).toBeInstanceOf(Error);
    expect(editsIn({ edits: [{ old: "a" }, { new: " b " }, { old: "c", new: "d" }] })).toEqual([
      { old: "a" },
      { new: "b" },
      { old: "c", new: "d" },
    ]);
  });

  it("shows its owner each change as it would be made, under what it is for", () => {
    const edits: Array<Edit> = [
      { new: "- **Third.**" },
      { old: "- **First.**" },
      { old: "a", new: "b" },
    ];
    expect(editsText(edits)).toBe(
      "**Add**\n\n- **Third.**\n\n**Remove**\n\n> - **First.**\n\n**Replace**\n\n> a\n\n**With**\n\nb",
    );
    expect(editsText([{ old: "one\ntwo" }])).toBe("**Remove**\n\n> one\n> two");
    expect(askView(HOW_OWNER_DECIDES, { edits, reason: "From this week." })).toEqual({
      title: "Change what agents read about how you decide?",
      why: "From this week.",
      fields: [],
      body: editsText(edits),
      format: "markdown",
    });
  });

  it("tells the weekly agent since when to read", () => {
    expect(weeklyTask(Date.UTC(2027, 0, 3))).toContain("since 3 January 2027.");
  });
});
