import { posix } from "node:path";
import { expect, it } from "vite-plus/test";
import { excerptOf, parseFileView, shownPath } from "../src/work-views.ts";
import { extensionOf, indentedJson, kindText, linesAt, lookOf, textIn } from "../web/file-text.ts";
import { fc } from "./property.ts";

const words = fc.oneof(
  fc.string({ unit: "grapheme", maxLength: 10 }),
  fc.constantFrom("", " ", "é", "لوحة", "😊", "__proto__"),
);
const encode = (text: string) => new TextEncoder().encode(text);
const normalized = (text: string) => text.replace(/^\uFEFF/, "").replaceAll(/\r\n?/g, "\n");

it("can stop at any byte of UTF-8 without inventing a letter or showing a partial last line", async () => {
  await fc.assert(
    fc.property(
      fc.array(fc.oneof(words, fc.constantFrom("\r", "\n", "\r\n"))),
      fc.nat(),
      (pieces, n) => {
        const whole = pieces.join("");
        const bytes = encode(whole);
        const cut = n % (bytes.length + 1);
        let prefix = "";
        for (const letter of whole) {
          if (encode(prefix + letter).length > cut) {
            break;
          }
          prefix += letter;
        }
        const lines = normalized(prefix).split("\n");
        if (lines.length > 1) {
          lines[lines.length - 1] = "";
        }
        expect(textIn(bytes.subarray(0, cut), true)).toBe(lines.join("\n"));
        expect(textIn(bytes, false)).toBe(normalized(whole));
        expect(textIn(new Uint8Array([...bytes, 0xff]), true)).toBeUndefined();
        expect(textIn(new Uint8Array([...bytes, 0]), false)).toBeUndefined();
      },
    ),
  );
});

it("reads CSV and TSV back as written, including quotes, embedded breaks and trailing empty cells", async () => {
  const cell = fc
    .array(fc.oneof(words, fc.constantFrom(",", "\t", '"', "\n", '""')), { maxLength: 5 })
    .map((parts) => parts.join(""));
  await fc.assert(
    fc.property(
      fc.array(fc.array(cell)),
      fc.constantFrom(",", "\t"),
      fc.boolean(),
      fc.boolean(),
      (rows, separator, quoteAll, windows) => {
        const quote = (value: string) =>
          quoteAll || value.includes(separator) || /["\n]/.test(value)
            ? `"${value.replaceAll('"', '""')}"`
            : value;
        const csv = rows.map((row) => row.map(quote).join(separator)).join("\n");
        const text = textIn(encode(windows ? csv.replaceAll("\n", "\r\n") : csv), false);
        const shown = rows.filter((row) => row.some((value) => value !== ""));
        expect(lookOf(separator === "," ? "rates.CSV" : "rates.tsv", "", text ?? "")).toEqual(
          shown.length
            ? { kind: "table", rows: shown }
            : { kind: "lines", text, isAsWritten: true },
        );
      },
    ),
  );
});

it("adds only whitespace between JSON tokens, including duplicate keys and long numbers", async () => {
  await fc.assert(
    fc.property(fc.json(), words, fc.bigInt(), (value, key, number) => {
      const name = JSON.stringify(key);
      const raw = `{${name}:[${value},${number},-0,1.000e+50],${name}:"\\u00e9"}`;
      const pretty = indentedJson(raw);
      const compact = pretty
        .split("\n")
        .map((line) => line.trimStart().replace(/^("(?:[^"\\]|\\.)*"):\s/, "$1:"))
        .join("");
      expect(compact).toBe(raw);
      expect(indentedJson(pretty)).toBe(pretty);
      const unfinished = raw.slice(0, -1);
      expect(indentedJson(unfinished)).toBe(unfinished);
    }),
  );
});

it("uses only a file's own suffix to choose a reader and a type label", async () => {
  await fc.assert(
    fc.property(
      words,
      fc.constantFrom("PDF", "CsV", "tSv", "Md", "markdown", "JSON", "TXT", "py"),
      (folder, suffix) => {
        const name = `${folder}.csv/plan.v2.${suffix}`;
        expect(extensionOf(name)).toBe(suffix.toLowerCase());
        expect(kindText(name)).toBe(suffix.length > 5 ? undefined : suffix.toUpperCase());
        expect(lookOf(name, "", "one")).toEqual(lookOf(`a.${suffix.toLowerCase()}`, "", "one"));
        expect(lookOf(`${folder}.md/README`, " TEXT/PLAIN; charset=utf-8", "one").kind).toBe(
          "prose",
        );
      },
    ),
  );
});

it("shows a file relative to its folder precisely when it is inside, even after dot segments", async () => {
  const dirs = fc.array(fc.constantFrom("", ".", "..", "files", "files2", "été"));
  await fc.assert(
    fc.property(dirs, dirs, (base, pieces) => {
      const folder = `/${base.join("/")}`;
      const path = [...pieces, "report.md"].join("/");
      const full = posix.resolve(folder, path);
      const relative = posix.relative(folder, full);
      expect(shownPath(folder, path)).toBe(relative.startsWith("../") ? full : relative);
    }),
  );
});

it("keeps the requested lines, their original numbers and blanks regardless of line endings", async () => {
  await fc.assert(
    fc.property(
      fc.array(words, { minLength: 1 }),
      fc.nat(),
      fc.nat(),
      fc.constantFrom("\r\n", "\n", "\r"),
      (lines, a, b, eol) => {
        const from = 1 + (a % lines.length);
        const to = from + (b % (lines.length + 1));
        const selected = lines.slice(from - 1, to);
        const text = selected.join("\n");
        expect(excerptOf(encode([...lines, ""].join(eol)), { from, to })).toEqual({
          text,
          from,
          lines: lines.length,
          isCut: false,
        });
        expect(linesAt(text, { start: 0, end: text.length }, from)).toEqual({
          from,
          to: Math.min(to, lines.length),
        });
      },
    ),
  );
});

it("cuts oversized lines at a character boundary", async () => {
  await fc.assert(
    fc.property(fc.integer({ min: 59_990, max: 60_000 }), (length) => {
      const text = "a".repeat(length) + "😊".repeat(10);
      const view = excerptOf(encode(text), undefined);
      if ("error" in view) {
        throw new Error(view.error);
      }
      expect(view.isCut).toBe(true);
      const saved = { kind: "text", path: "report.txt", at: 1, ...view };
      expect(parseFileView(saved)).toEqual(saved);
      expect(view.text.isWellFormed()).toBe(true);
      expect(text.startsWith(view.text)).toBe(true);
      expect(view.text.length).toBeGreaterThanOrEqual(59_999);
      expect(view.text.length).toBeLessThanOrEqual(60_000);
    }),
  );
});
