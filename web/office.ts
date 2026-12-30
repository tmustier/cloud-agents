import { strFromU8, unzipSync } from "fflate";
import type { UnzipFileInfo } from "fflate";
import type { convertToHtml } from "mammoth";
import { format as formatted } from "ssf";
import { sizeText } from "./file-text.ts";
import type { FileLook, SheetLook } from "./file-text.ts";

export type PackedFormat = "word" | "excel" | "zip";

type Unpacked = { look: FileLook; isCut: boolean };

// agent-default (not a user rule): 2026-12-30 — one part of a packed file that unpacks to more than this could fill a phone's memory.
const MOST_UNPACKED = 80_000_000;
// agent-default (not a user rule): 2026-12-30 — how much of one sheet shows, which a phone still draws at once.
const MOST_ROWS = 2000;
const MOST_COLUMNS = 100;

declare global {
  interface Window {
    /** Its build for browsers puts itself there. */
    mammoth?: { convertToHtml: typeof convertToHtml };
  }
}

/** Reads a file whose parts are packed together. */
export async function lookOfPacked(format: PackedFormat, bytes: Uint8Array): Promise<Unpacked> {
  if (format === "word") {
    return { look: { kind: "document", html: await wordHtml(bytes) }, isCut: false };
  }
  return format === "excel"
    ? { look: { kind: "sheets", sheets: sheetsIn(bytes) }, isCut: false }
    : listed(bytes);
}

/** The names and sizes of what is in a zip. */
function listed(bytes: Uint8Array): Unpacked {
  const files: Array<UnzipFileInfo> = [];
  unzipSync(bytes, {
    filter: (file) => {
      if (!file.name.endsWith("/")) {
        files.push(file);
      }
      return false;
    },
  });
  const rows = files
    .slice(0, MOST_ROWS)
    .map(({ name, originalSize }) => [name, sizeText(originalSize)]);
  return {
    look: { kind: "table", rows: [["Name", "Size"], ...rows] },
    isCut: files.length > MOST_ROWS,
  };
}

const KEPT = new Set(
  "A BLOCKQUOTE BR DD DL DT EM H1 H2 H3 H4 H5 H6 IMG LI OL P S STRONG SUB SUP TABLE TBODY TD TH THEAD TR U UL".split(
    " ",
  ),
);
const PICTURE = /^data:image\/(?:png|jpeg|gif|webp);/i;

async function wordHtml(bytes: Uint8Array): Promise<string> {
  await import(/* @vite-ignore */ WORD_READER);
  if (window.mammoth === undefined) {
    throw new Error("The reader for Word files didn’t start");
  }
  const { value } = await window.mammoth.convertToHtml({
    arrayBuffer: bytes.slice().buffer,
  });
  const { body } = new DOMParser().parseFromString(value, "text/html");
  for (const element of body.querySelectorAll("*")) {
    clean(element);
  }
  return body.innerHTML;
}

/** Leaves of `element` what is there to read: no script, address or style of the file's own gets into the page. */
function clean(element: Element): void {
  if (!KEPT.has(element.tagName)) {
    element.remove();
    return;
  }
  const said = Object.fromEntries(
    Array.from(element.attributes, ({ name, value }) => [name, value]),
  );
  for (const name of Object.keys(said)) {
    element.removeAttribute(name);
  }
  for (const name of ["colspan", "rowspan"]) {
    if (/^\d{1,4}$/.test(said[name] ?? "")) {
      element.setAttribute(name, said[name] ?? "");
    }
  }
  if (element.tagName === "A" && /^(?:https?:|mailto:|tel:)/i.test(said["href"] ?? "")) {
    element.setAttribute("href", said["href"] ?? "");
    element.setAttribute("target", "_blank");
    element.setAttribute("rel", "noreferrer");
  }
  if (element.tagName === "IMG") {
    if (PICTURE.test(said["src"] ?? "")) {
      element.setAttribute("src", said["src"] ?? "");
      element.setAttribute("alt", said["alt"] ?? "");
    } else {
      element.replaceWith(`[Picture${said["alt"] ? `: ${said["alt"]}` : ""}]`);
    }
  }
}

const named = (root: Document | Element, name: string): Array<Element> => [
  ...root.getElementsByTagNameNS("*", name),
];

const wordsIn = (root: Element): string =>
  named(root, "t")
    // How a word is pronounced stands beside it as text of its own.
    .filter((one) => one.parentElement?.localName !== "rPh")
    .map((one) => one.textContent ?? "")
    .join("");

type Formats = { codes: ReadonlyArray<string | number>; date1904: boolean };

function sheetsIn(bytes: Uint8Array): Array<SheetLook> {
  const files = unzipSync(bytes, {
    filter: ({ name, originalSize }) =>
      /^xl\/(?:[^/]+\.xml|_rels\/[^/]+|worksheets\/[^/]+\.xml)$/i.test(name) &&
      originalSize <= MOST_UNPACKED,
  });
  const read = (path: string): Document | undefined => {
    const file = files[path];
    return file && new DOMParser().parseFromString(strFromU8(file), "application/xml");
  };
  const book = read("xl/workbook.xml");
  if (book === undefined) {
    throw new Error("No workbook in it");
  }
  const links = read("xl/_rels/workbook.xml.rels");
  const targets = new Map(
    links === undefined
      ? []
      : named(links, "Relationship").map((one) => [
          one.getAttribute("Id"),
          new URL(one.getAttribute("Target") ?? "", "file:///xl/").pathname.slice(1),
        ]),
  );
  const strings = read("xl/sharedStrings.xml");
  const shared = strings === undefined ? [] : named(strings, "si").map(wordsIn);
  const [settings] = named(book, "workbookPr");
  const formats = {
    codes: codesIn(read("xl/styles.xml")),
    date1904: /^(?:1|true)$/.test(settings?.getAttribute("date1904") ?? ""),
  };
  return named(book, "sheet")
    .filter((one) => (one.getAttribute("state") ?? "visible") === "visible")
    .flatMap((one) => {
      const link = [...one.attributes].find(({ localName }) => localName === "id")?.value ?? null;
      const sheet = read(targets.get(link) ?? "");
      const name = one.getAttribute("name") ?? "Sheet";
      return sheet === undefined ? [] : [{ name, ...cellsIn(sheet, shared, formats) }];
    });
}

/** How the cells of each style write their numbers. */
function codesIn(styles: Document | undefined): Array<string | number> {
  if (styles === undefined) {
    return [];
  }
  const own = new Map(
    named(styles, "numFmt").map((one) => [
      Number(one.getAttribute("numFmtId")),
      one.getAttribute("formatCode") ?? "General",
    ]),
  );
  const [cells] = named(styles, "cellXfs");
  return cells === undefined
    ? []
    : named(cells, "xf").map((one) => {
        const id = Number(one.getAttribute("numFmtId") ?? 0);
        return own.get(id) ?? id;
      });
}

function cellsIn(
  sheet: Document,
  shared: ReadonlyArray<string>,
  formats: Formats,
): Omit<SheetLook, "name"> {
  let number = 0;
  const all = named(sheet, "row").map((row) => {
    number = Number(row.getAttribute("r") ?? number + 1);
    let column = 0;
    const cells = new Map(
      named(row, "c").flatMap((cell) => {
        const letters = /^[A-Z]+/.exec(cell.getAttribute("r") ?? "")?.[0];
        column = letters === undefined ? column + 1 : columnOf(letters);
        const shown = shownIn(cell, shared, formats);
        return shown.text === "" ? [] : [[column, shown] as const];
      }),
    );
    return { number, cells };
  });
  const rows = all.filter(({ cells }) => cells.size > 0);
  const used = [...new Set(rows.flatMap(({ cells }) => [...cells.keys()]))].toSorted(
    (one, other) => one - other,
  );
  const columns = used.slice(0, MOST_COLUMNS);
  return {
    columns: columns.map(lettersOf),
    rows: rows.slice(0, MOST_ROWS).map(({ number: at, cells }) => ({
      number: at,
      cells: columns.map((one) => cells.get(one)),
    })),
    isCut: rows.length > MOST_ROWS || used.length > MOST_COLUMNS,
  };
}

function shownIn(cell: Element, shared: ReadonlyArray<string>, { codes, date1904 }: Formats) {
  const type = cell.getAttribute("t") ?? "n";
  const value = named(cell, "v")[0]?.textContent ?? "";
  if (type === "inlineStr") {
    return { text: wordsIn(cell), isNumber: false };
  }
  if (value === "") {
    // A program other than a spreadsheet may leave a formula without what it comes to.
    const formula = named(cell, "f")[0]?.textContent ?? "";
    return { text: formula === "" ? "" : `=${formula}`, isNumber: false };
  }
  if (type === "s") {
    return { text: shared[Number(value)] ?? "", isNumber: false };
  }
  if (type === "b") {
    return { text: value === "1" ? "TRUE" : "FALSE", isNumber: false };
  }
  if (type !== "n" || !Number.isFinite(Number(value))) {
    return { text: value, isNumber: false };
  }
  return {
    text: numberText(codes[Number(cell.getAttribute("s") ?? 0)] ?? 0, Number(value), date1904),
    isNumber: true,
  };
}

function numberText(code: string | number, value: number, date1904: boolean): string {
  try {
    return formatted(code, value, { date1904 }).trim();
  } catch {
    return String(value);
  }
}

const A = 64;

export const columnOf = (letters: string): number =>
  Array.from(letters).reduce((sum, letter) => sum * 26 + letter.charCodeAt(0) - A, 0);

export function lettersOf(column: number): string {
  const last = (column - 1) % 26;
  const before = (column - 1 - last) / 26;
  return `${before === 0 ? "" : lettersOf(before)}${String.fromCharCode(A + 1 + last)}`;
}
