/** One sheet of a spreadsheet. `columns` are the letters of those that hold something. */
export type SheetLook = {
  name: string;
  columns: ReadonlyArray<string>;
  rows: ReadonlyArray<{
    number: number;
    /** One for each of the columns. */
    cells: ReadonlyArray<{ text: string; isNumber: boolean } | undefined>;
  }>;
  isCut: boolean;
};

/** How a file reads: Markdown and tables drawn, and anything else as its lines. */
export type FileLook =
  | { kind: "markdown"; text: string }
  | { kind: "table"; rows: ReadonlyArray<ReadonlyArray<string>> }
  | { kind: "prose"; text: string }
  /** What a Word file says, as HTML that is safe to draw. */
  | { kind: "document"; html: string }
  | { kind: "sheets"; sheets: ReadonlyArray<SheetLook> }
  /** `isAsWritten`: its lines are those of the file, so their numbers mean something to the agent. */
  | { kind: "lines"; text: string; isAsWritten: boolean };

// agent-default (not a user rule): 2026-12-30 — a table of more rows than this shows as lines, which a phone draws faster.
const MOST_ROWS = 2000;

/** The ending of a file's name, without what only looks like one. */
export const EXTENSION = /\.([a-z0-9]{1,5})$/i;

/** What kind of file it is, by its name: `PDF`. */
export const kindText = (name: string): string | undefined =>
  EXTENSION.exec(name)?.[1]?.toUpperCase();

export const sizeText = (bytes: number): string =>
  bytes < 1_000_000
    ? `${Math.max(1, Math.round(bytes / 1000))} KB`
    : `${(bytes / 1_000_000).toFixed(1)} MB`;

export const extensionOf = (name: string): string =>
  /\.([^./]+)$/.exec(name)?.[1]?.toLowerCase() ?? "";

export const typeOf = (contentType: string): string =>
  contentType.split(";")[0]?.trim().toLowerCase() ?? "";

/** What `bytes` say when they are text. `isCut`: they stop somewhere in the file, maybe within a letter. */
export function textIn(bytes: Uint8Array, isCut: boolean): string | undefined {
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytes, { stream: isCut });
  } catch {
    return undefined;
  }
  if (text.includes("\0")) {
    return undefined;
  }
  const lines = text.replaceAll(/\r\n?/g, "\n");
  return isCut ? lines.slice(0, lines.lastIndexOf("\n") + 1 || undefined) : lines;
}

export function lookOf(name: string, contentType: string, text: string): FileLook {
  const extension = extensionOf(name);
  const type = typeOf(contentType);
  if (["md", "markdown", "mdx"].includes(extension) || type === "text/markdown") {
    return { kind: "markdown", text: withPlainHead(text) };
  }
  if (["csv", "tsv"].includes(extension) || type === "text/csv") {
    const rows = rowsIn(text, extension === "tsv" ? "\t" : ",");
    if (rows.length > 0 && rows.length <= MOST_ROWS) {
      return { kind: "table", rows };
    }
  }
  if ((extension === "json" || type === "application/json") && !text.trim().includes("\n")) {
    const indented = indentedJson(text);
    return { kind: "lines", text: indented, isAsWritten: indented === text };
  }
  return extension === "txt" || (extension === "" && type === "text/plain")
    ? { kind: "prose", text }
    : { kind: "lines", text, isAsWritten: true };
}

/** `text` with the settings some Markdown starts with, between two `---`, as a block of code: it would be a heading. */
function withPlainHead(text: string): string {
  const [whole, head] = /^---\n([\s\S]*?)\n---(?:\n|$)/.exec(text) ?? [];
  return whole === undefined || head === undefined || head.includes("```")
    ? text
    : `\`\`\`yaml\n${head}\n\`\`\`\n${text.slice(whole.length)}`;
}

/** The rows of a CSV file, whose quoted cells may hold separators, line breaks and doubled quotes. */
export function rowsIn(text: string, separator: string): Array<Array<string>> {
  const rows: Array<Array<string>> = [];
  let row: Array<string> = [];
  let cell = "";
  let isQuoted = false;
  const endCell = () => {
    row.push(cell);
    cell = "";
  };
  const endRow = () => {
    endCell();
    if (row.some((one) => one !== "")) {
      rows.push(row);
    }
    row = [];
  };
  for (let at = 0; at < text.length; at += 1) {
    const letter = text.charAt(at);
    if (isQuoted) {
      if (letter !== '"') {
        cell += letter;
      } else if (text[at + 1] === '"') {
        cell += letter;
        at += 1;
      } else {
        isQuoted = false;
      }
    } else if (letter === '"' && cell === "") {
      isQuoted = true;
    } else if (letter === separator) {
      endCell();
    } else if (letter === "\n") {
      endRow();
    } else {
      cell += letter;
    }
  }
  endRow();
  return rows;
}

/** JSON on one line, spread over several. Its values stay letter for letter: parsing would round a long number. */
export function indentedJson(text: string): string {
  try {
    JSON.parse(text);
  } catch {
    return text;
  }
  let depth = 0;
  const line = () => `\n${"  ".repeat(depth)}`;
  const parts = text.match(/"(?:[^"\\]|\\.)*"|[[\]{}:,]|[^\s"[\]{}:,]+/g) ?? [];
  return parts
    .map((part, index) => {
      if (part === "{" || part === "[") {
        depth += 1;
        const next = parts[index + 1];
        return next === "}" || next === "]" ? part : `${part}${line()}`;
      }
      if (part === "}" || part === "]") {
        depth -= 1;
        const before = parts[index - 1];
        return before === "{" || before === "[" ? part : `${line()}${part}`;
      }
      return part === "," ? `,${line()}` : part === ":" ? ": " : part;
    })
    .join("");
}

const breaksIn = (text: string): number => text.split("\n").length - 1;

/** Which lines of `text` the letters from `start` to `end` are on, when its first is line `first`. */
export function linesAt(
  text: string,
  { start, end }: { start: number; end: number },
  first: number,
) {
  const from = first + breaksIn(text.slice(0, start));
  return { from, to: from + breaksIn(text.slice(start, end)) };
}
