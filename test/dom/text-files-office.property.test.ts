// @vitest-environment jsdom
import { strToU8, zipSync } from "fflate";
import { expect, it, vi } from "vite-plus/test";
import { columnOf, lettersOf, lookOfPacked } from "../../web/office.ts";
import { fc } from "../property.ts";

vi.mock(WORD_READER, async () => {
  window.mammoth = await vi.importActual<NonNullable<Window["mammoth"]>>(
    "mammoth/mammoth.browser.min.js",
  );
  return {};
});

const words = fc.constantFrom(
  "text",
  "A & B",
  "👩🏽‍🚀",
  "<tag>",
  "草",
  "é",
  "مرحبا",
  "__proto__",
  '"a"',
);
const xml = (text: string) =>
  text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");

it("keeps Word text and permitted links without turning its words into HTML", async () => {
  await fc.assert(
    fc.asyncProperty(
      fc.array(words, { minLength: 1 }),
      fc.constantFrom(
        "https://example.org/",
        "mailto:test@example.org",
        "tel:123",
        "file:///notes",
        "relative.txt",
      ),
      async (pieces, href) => {
        const runs = pieces.map((piece) => `<w:r><w:t>${xml(piece)}</w:t></w:r>`).join("");
        const doc = zipSync(
          {
            "word/document.xml": strToU8(
              `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><w:body><w:p><w:hyperlink r:id="link">${runs}</w:hyperlink></w:p></w:body></w:document>`,
            ),
            "word/_rels/document.xml.rels": strToU8(
              `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="link" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="${href}" TargetMode="External"/></Relationships>`,
            ),
          },
          { level: 0 },
        );
        const { look } = await lookOfPacked("word", doc);
        if (look.kind !== "document") {
          throw new Error("Expected Word document");
        }
        const { body } = new DOMParser().parseFromString(look.html, "text/html");
        expect(body.textContent).toBe(pieces.join(""));
        expect([...body.querySelectorAll("*")].map((e) => e.tagName)).toEqual(["P", "A"]);
        const link = body.querySelector("a");
        if (href.startsWith("file:") || href === "relative.txt") {
          expect(link?.hasAttribute("href")).toBe(false);
        } else {
          expect(link?.getAttribute("href")).toBe(href);
          expect(link?.rel).toBe("noreferrer");
          expect(link?.target).toBe("_blank");
        }
      },
    ),
  );
});

it("round trips every spreadsheet column up to XFD", async () => {
  await fc.assert(
    fc.property(fc.integer({ min: 1, max: 16_384 }), (column) => {
      const name = lettersOf(column);
      expect(name).toMatch(/^[A-Z]{1,3}$/);
      expect(columnOf(name)).toBe(column);
    }),
  );
});

const columnNames = ["A", "Z", "AA", "BA", "AAA", "XFD"];
const cell = fc.oneof(
  words.map((word) => ({ type: "inlineStr", body: `<is><t>${xml(word)}</t></is>`, text: word })),
  fc
    .integer({ min: -100, max: 100 })
    .map((value) => ({ type: "n", body: `<v>${value}</v>`, text: String(value) })),
  fc.constantFrom(
    { type: "s", body: "<v>0</v>", text: "shared text" },
    { type: "s", body: "", text: "" },
    { type: "b", body: "", text: "" },
    { type: "b", body: "<v>1</v>", text: "TRUE" },
    { type: "b", body: "<v>0</v>", text: "FALSE" },
    { type: "b", body: "<f>B1&gt;10</f>", text: "=B1>10" },
    { type: "n", body: "<f>3+4</f><v>7</v>", text: "7" },
  ),
);

it("places sparse cells at their addresses without inventing values for blanks or uncached formulas", async () => {
  const row = fc.record({
    gap: fc.integer({ min: 1, max: 100 }),
    entries: fc.array(fc.option(cell, { nil: undefined }), { maxLength: columnNames.length }),
  });
  await fc.assert(
    fc.asyncProperty(
      fc.array(row, { minLength: 1, maxLength: 5 }),
      fc.boolean(),
      async (source, absolute) => {
        let number = 0;
        const rows = source.map(({ gap, entries }) => ({ number: (number += gap), entries }));
        const content = rows.map(({ number: at, entries }) => {
          const cells = entries.map((item, i) =>
            item ? `<c r="${columnNames[i]}${at}" t="${item.type}">${item.body}</c>` : "",
          );
          return `<row r="${at}">${cells.join("")}</row>`;
        });
        const sheet = zipSync(
          {
            "xl/workbook.xml": strToU8(
              `<workbook xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Hidden" state="hidden" r:id="s"/><sheet name="Checks" r:id="s"/></sheets></workbook>`,
            ),
            "xl/_rels/workbook.xml.rels": strToU8(
              `<Relationships><Relationship Id="s" Target="${absolute ? "/xl/" : ""}worksheets/first.xml"/></Relationships>`,
            ),
            "xl/sharedStrings.xml": strToU8(
              `<sst><si><r><t>shared </t></r><r><t>text</t></r><rPh><t>reading</t></rPh></si></sst>`,
            ),
            "xl/worksheets/first.xml": strToU8(
              `<worksheet><sheetData>${content.join("")}</sheetData></worksheet>`,
            ),
          },
          { level: 0 },
        );
        const columns = columnNames.filter((_, i) => rows.some(({ entries }) => entries[i]?.text));
        const expected = rows
          .filter(({ entries }) => entries.some((item) => item?.text))
          .map(({ number: at, entries }) => ({
            number: at,
            cells: columns.map((name) => {
              const item = entries[columnNames.indexOf(name)];
              return item?.text ? { text: item.text, isNumber: item.type === "n" } : undefined;
            }),
          }));
        expect(await lookOfPacked("excel", sheet)).toEqual({
          isCut: false,
          look: {
            kind: "sheets",
            sheets: [{ name: "Checks", columns, rows: expected, isCut: false }],
          },
        });
      },
    ),
  );
});

it("lists zip files, not directories, with names and original sizes independent of compression", async () => {
  await fc.assert(
    fc.asyncProperty(
      fc.array(fc.tuple(words, fc.integer({ min: 0, max: 20 }))),
      fc.constantFrom(0, 6),
      async (entries, level) => {
        const files = entries.map(([name, kb], index) => ({
          path: `folder/${index}-${name}.txt`,
          kb,
        }));
        const archive = zipSync(
          {
            "folder/": new Uint8Array(),
            ...Object.fromEntries(files.map(({ path, kb }) => [path, new Uint8Array(kb * 1000)])),
          },
          { level },
        );
        const rows = [
          ["Name", "Size"],
          ...files.map(({ path, kb }) => [path, `${Math.max(1, kb)} KB`]),
        ];
        expect(await lookOfPacked("zip", archive)).toEqual({
          isCut: false,
          look: { kind: "table", rows },
        });
      },
    ),
  );
});
