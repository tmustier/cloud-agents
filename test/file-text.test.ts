import { expect, it } from "vite-plus/test";
import { toSend } from "../web/draft.ts";
import type { CommentChip } from "../web/draft.ts";
import { indentedJson, linesAt, lookOf, rowsIn, textIn } from "../web/file-text.ts";

const bytes = (text: string) => new TextEncoder().encode(text);

it("reads text, and tells it from what isn't", () => {
  expect(textIn(bytes("Zoë\r\nhere"), false)).toBe("Zoë\nhere");
  expect(textIn(bytes(""), false)).toBe("");
  expect(textIn(new Uint8Array([0x25, 0x50, 0xff, 0xfe]), false)).toBeUndefined();
  expect(textIn(bytes("a\0b"), false)).toBeUndefined();
});

it("ends the part of a long file at a whole line, also when it was cut within a letter", () => {
  const cut = bytes("one\ntwo Zoë").slice(0, -1);
  expect(textIn(cut, true)).toBe("one\n");
  expect(textIn(cut, false)).toBeUndefined();
  expect(textIn(bytes("one long li"), true)).toBe("one long li");
});

it("draws a file by its name, or by its type when the name says nothing", () => {
  expect(lookOf("a.md", "text/markdown; charset=utf-8", "# Hi")).toEqual({
    kind: "markdown",
    text: "# Hi",
  });
  expect(lookOf("a.csv", "text/csv", "a,b\n1,2")).toEqual({
    kind: "table",
    rows: [
      ["a", "b"],
      ["1", "2"],
    ],
  });
  expect(lookOf("notes.txt", "text/plain", "Hi").kind).toBe("prose");
  expect(lookOf("README", "text/plain", "Hi").kind).toBe("prose");
  expect(lookOf("a.ts", "", "let a;")).toEqual({
    kind: "lines",
    text: "let a;",
    isAsWritten: true,
  });
  expect(lookOf("a.csv", "text/csv", "1\n".repeat(3000)).kind).toBe("lines");
});

it("keeps the settings at the head of a Markdown file from becoming a heading", () => {
  const look = lookOf("a.md", "", "---\nname: a\n---\nHi\n\n---\n");
  expect(look).toEqual({ kind: "markdown", text: "```yaml\nname: a\n```\nHi\n\n---\n" });
});

it("reads quoted cells of a table", () => {
  expect(rowsIn('a,"b, ""c""\nd"\n\ne,\n', ",")).toEqual([
    ["a", 'b, "c"\nd'],
    ["e", ""],
  ]);
});

it("spreads JSON on one line over several without changing a value", () => {
  expect(indentedJson('{"id":12345678901234567890,"a":[],"b":["x, {y}",{"c":null}]}')).toBe(
    [
      "{",
      '  "id": 12345678901234567890,',
      '  "a": [],',
      '  "b": [',
      '    "x, {y}",',
      "    {",
      '      "c": null',
      "    }",
      "  ]",
      "}",
    ].join("\n"),
  );
  expect(indentedJson('{"a":')).toBe('{"a":');
});

it("counts the lines that words are on", () => {
  const text = "one\ntwo\nthree\n";
  expect(linesAt(text, { start: 4, end: 7 }, 1)).toEqual({ from: 2, to: 2 });
  expect(linesAt(text, { start: 4, end: 13 }, 40)).toEqual({ from: 41, to: 42 });
});

it("sends comments on a file as quotes, and those on code with its indentation", () => {
  const chip: CommentChip = {
    kind: "comment",
    id: "comment:1",
    label: "Which page?",
    on: "`a.md`, under “Who”",
    code: "James Harris\nof Wells",
    text: "Which page?",
    place: { file: "f1", start: 3, end: 9 },
    isProse: true,
  };
  const code = "if (a) {\n\n    go();\n}";
  const onCode = { ...chip, id: "comment:2", on: "`a.ts` lines 3–6", code, isProse: false };
  expect(toSend([chip, " ", { ...onCode, text: "Why?" }, " And thanks"]).text).toBe(
    `On \`a.md\`, under “Who”:\n> James Harris\n> of Wells\n\nWhich page?\n\nOn \`a.ts\` lines 3–6:\n\`\`\`\n${code}\n\`\`\`\n\nWhy?\n\nAnd thanks`,
  );
});
