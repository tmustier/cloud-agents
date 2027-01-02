import babel from "prettier/plugins/babel";
import estree from "prettier/plugins/estree";
import postcss from "prettier/plugins/postcss";
import { format } from "prettier/standalone";
import { expect, it } from "vite-plus/test";
import { numbersFor, respaced, samePlaces } from "../web/code-layout.ts";
import { patchKinds } from "../web/patch-kinds.ts";
import { fc } from "./property.ts";

const plugins = [babel, estree, postcss];
const laidOut = async (written: string, parser = "babel", printWidth = 40) =>
  respaced(written, await format(written, { parser, plugins, printWidth, quoteProps: "preserve" }));
const letters = (text: string) => text.replaceAll(/\s/g, "");

it("puts statements on lines of their own and leaves quotes, commas and brackets as they are written", async () => {
  expect(
    await laidOut(`const a = { 'b': 1, c: [1, 2] }; for (const d of e) { if (d) f('it\\'s', d) }`),
  ).toBe(
    [
      "const a = { 'b': 1, c: [1, 2] };",
      "for (const d of e) {",
      String.raw`  if (d) f('it\'s', d)`,
      "}",
      "",
    ].join("\n"),
  );
  expect(await laidOut("a{color:RED;margin:0 1px}b{top:0}", "css")).toBe(
    "a {\n  color: RED;\n  margin: 0 1px\n}\nb {\n  top: 0\n}\n",
  );
});

it("doesn't put what is returned on a line of its own where Prettier added a bracket", async () => {
  const shown = await laidOut(
    "const View = () => { return <section><h1>{title}</h1><p>{words}</p></section>; };",
  );
  expect(shown).toContain("return <section>\n");
  expect(shown).toContain("</section>;\n");
});

it("says so when a formatted text is another text", () => {
  expect(respaced("abc".repeat(40), "xyz".repeat(40))).toBeUndefined();
});

const word = fc.constantFrom("a", "bee", "'it''s'", '"x, y"', "`t ${u} v`", "1.50", "0XFF");
const code: fc.Arbitrary<string> = fc.letrec<{ value: string; statement: string }>((tie) => ({
  value: fc.oneof(
    { maxDepth: 3 },
    fc.constantFrom(
      "a",
      "bee",
      String.raw`'it\'s  so'`,
      '"x, y"',
      "`t  ${u} v`",
      "1.50",
      "0XFF",
      "/a b/g",
    ),
    fc.array(tie("value"), { maxLength: 4 }).map((all) => `[${all.join(",")}]`),
    fc.array(tie("value"), { maxLength: 4 }).map((all) => `f(${all.join(", ")})`),
    tie("value").map((one) => `{ 'k': ${one}, l: (${one}) }.k`),
    tie("value").map((one) => `((x) => (${one}))(1)`),
    tie("value").map((one) => `(a ? ${one} : (${one}))`),
  ),
  statement: fc.oneof(
    { maxDepth: 3 },
    tie("value").map((one) => `v = ${one};`),
    tie("value").map((one) => `/* a  note */ if (a) { g(${one}) } else h();`),
    fc.array(tie("statement"), { maxLength: 3 }).map((all) => `{ ${all.join(" ")} }`),
  ),
})).statement;

it("changes no letter, and nothing that the code does", async () => {
  await fc.assert(
    fc.asyncProperty(fc.array(code, { minLength: 1, maxLength: 4 }), async (parts) => {
      const written = parts.join(" ");
      const shown = await laidOut(written);
      expect(letters(shown ?? "")).toBe(letters(written));
      const again = await format(shown ?? "", { parser: "babel", plugins, trailingComma: "none" });
      expect(letters(again)).toBe(
        letters(await format(written, { parser: "babel", plugins, trailingComma: "none" })),
      );
    }),
  );
});

it("finds the same words in the file and as they are shown, whichever of them was picked", async () => {
  await fc.assert(
    fc.property(
      fc.array(fc.tuple(word, fc.constantFrom("", " ", "\n"), fc.constantFrom("", "  ", "\n\n"))),
      fc.nat(),
      fc.nat(),
      (parts, from, length) => {
        const written = parts.map(([one, space]) => one + space).join("");
        const shown = parts.map(([one, , space]) => one + space).join("");
        const start = from % (written.length + 1);
        const end = Math.min(start + length, written.length);
        const { toOther, toOne } = samePlaces(written, shown);
        const there = toOther({ start, end });
        expect(letters(shown.slice(there.start, there.end))).toBe(
          letters(written.slice(start, end)),
        );
        if (letters(written.slice(start, end)) !== "") {
          const back = toOne(there);
          expect(written.slice(back.start, back.end)).toBe(written.slice(start, end).trim());
        }
      },
    ),
  );
});

it("numbers the lines of the file where they begin", () => {
  expect(numbersFor("a; b;\n\nc(d); e;", "a;\nb;\n\nc(\n  d\n);\ne;", 5)).toEqual([
    5,
    undefined,
    undefined,
    7,
    undefined,
    undefined,
    undefined,
  ]);
});

it("tells the lines of a patch over several files from their headings", () => {
  const patch = [
    ["file", "diff --git a/a b/a"],
    ["note", "index 1..2"],
    ["note", "--- a/a"],
    ["note", "+++ b/a"],
    ["hunk", "@@ -1,2 +1,2 @@ f()"],
    ["same", " one"],
    ["remove", "--- two"],
    ["add", "+++ two"],
    ["note", String.raw`\ No newline at end of file`],
    ["file", "diff --git a/b b/b"],
    ["note", "--- a/b"],
    ["note", "+++ b/b"],
    ["hunk", "@@ -1 +0,0 @@"],
    ["remove", "-gone"],
    ["note", ""],
  ];
  expect(patchKinds(patch.map(([, line = ""]) => line))).toEqual(patch.map(([kind]) => kind));
});
