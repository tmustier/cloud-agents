import { describe, expect, it } from "vite-plus/test";
import { handBackOf, leadOf } from "../clients/pi-roam/shared/hand-back.ts";

describe("an answer that hands back work", () => {
  it("is its result, the proof line by line, and the rest under its parts' names", () => {
    expect(
      handBackOf(`**The charts follow the theme, and it is released.** Reload to see it.

**What I need from you**
- Nothing.

**What I chose for you**
- Blue bars in both themes.

**What I checked**
- **Tests:** 212 passed.
- **Not checked:** Safari.
  I have none here.
- Both themes on a phone.

**Good to know:** the old theme is one commit back.

**Links**
- [The change](https://example.com)`),
    ).toEqual({
      result: `**The charts follow the theme, and it is released.** Reload to see it.

**What I need from you**
- Nothing.`,
      proof: [
        { kind: "chose", text: "- Blue bars in both themes." },
        { kind: "checked", text: "- **Tests:** 212 passed.\n- Both themes on a phone." },
        { kind: "notChecked", text: "Safari.\n  I have none here." },
      ],
      rest: {
        text: `**Good to know:** the old theme is one commit back.

**Links**
- [The change](https://example.com)`,
        names: ["Good to know", "Links"],
      },
    });
  });

  it("ends a part of the proof with its paragraph, or with its list", () => {
    const one = handBackOf(
      "Done.\n\n**Checked:** the tests pass.\n\nHow it works is in the notes.",
    );
    expect(one?.proof).toEqual([{ kind: "checked", text: "The tests pass." }]);
    expect(one?.rest).toEqual({ text: "How it works is in the notes.", names: [] });
    const two = handBackOf("Done.\n\n## Checks\n\n- one\n\n- two\n\n  more of two\n\nAfter.");
    expect(two?.proof).toEqual([{ kind: "checked", text: "- one\n\n- two\n\n  more of two" }]);
    expect(two?.rest?.text).toBe("After.");
  });

  it("keeps what is said between two parts of the proof in sight", () => {
    const { result, rest } =
      handBackOf(
        "Done.\n\n**Chose for you:** blue.\n\n**Good to know:** slow.\n\n**Checked:** yes.",
      ) ?? {};
    expect(result).toBe("Done.\n\n**Good to know:** slow.");
    expect(rest).toBeUndefined();
  });

  it("folds nothing away that asks something of its reader", () => {
    const { result, rest } =
      handBackOf(
        "Done.\n\n**Checked:** yes.\n\n**Links**\n- one\n\n**Still needed from you:** the billing.\n\n**Next:** more.\n\nShall I merge it?",
      ) ?? {};
    expect(result).toBe(
      "Done.\n\n**Still needed from you:** the billing.\n\n**Next:** more.\n\nShall I merge it?",
    );
    expect(rest).toEqual({ text: "**Links**\n- one", names: ["Links"] });
    const loose = handBackOf("Done.\n\n**Checked:** yes.\n\nThe log is long.\n\nShall I merge it?");
    expect(loose?.result).toBe("Done.\n\nShall I merge it?");
    expect(loose?.rest?.text).toBe("The log is long.");
  });

  it("keeps in sight what is not done yet, and folds the rest", () => {
    const handed = handBackOf(
      "Released.\n\n**Checked:** the tests\n\n**Still to do:** the phone\n\n**How it works**\n- one",
    );
    expect(handed?.result).toBe("Released.\n\n**Still to do:** the phone");
    expect(handed?.rest).toEqual({ text: "**How it works**\n- one", names: ["How it works"] });
  });

  it.each([
    ["What I chose for you", "chose"],
    ["Checked", "checked"],
    ["What I checked", "checked"],
    ["Checks", "checked"],
    ["Not checked yet", "notChecked"],
    ["What I didn't check", "notChecked"],
    ["Haven't tested", "notChecked"],
    ["Left open", "leftOpen"],
    ["Still open", "leftOpen"],
  ])("reads %s", (label, kind) => {
    expect(handBackOf(`Done.\n\n**${label}:** something.`)?.proof).toEqual([
      { kind, text: "Something." },
    ]);
  });

  it.each([
    "**Yes, both.** A check costs a cent.",
    "**What it checks**\n- one",
    "Done.\n\n**What I did and didn't check:** a bit of both.",
    "**Checked** the tests, all pass.",
    "Done.\n\n```\n**Checked:** in code\n```",
    "Done.\n\n**Checked:** see [the log].\n\n[the log]: https://example.com",
    "**Checked:**",
  ])("leaves %j as it is", (text) => {
    expect(handBackOf(text)).toBeUndefined();
  });
});

describe("the first paragraph of an answer that asks", () => {
  it.each([
    ["It works.\n\n**Checked:** all.\n\nMore.", "It works.", "**Checked:** all.\n\nMore."],
    ["## Done\n\nIt works.\n\n- one\n- two", "## Done\n\nIt works.", "- one\n- two"],
    ["It works.", "It works.", ""],
    ["See [the log].\n\nMore.\n\n[the log]: https://a.example", undefined, ""],
  ])("cuts %j", (text, lead, rest) => {
    expect(leadOf(text)).toEqual({ lead: lead ?? text, rest });
  });
});
