import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { stripVTControlCharacters } from "node:util";
import { isJsonObject } from "../src/parse.ts";

export type Failure = { title: string; text: string };

// agent-default (not a user rule): 2027-01-01 — how much of a failure is shown before its whole log.
const LINES = 30;
const WIDTH = 400;

const VITEST = /^\s*FAIL\s+(test\/\S+.*)$/;
const OWN = /^✗ (.+)$/;
/** What ends a failure of Vitest: the rule before the next one, and the totals. */
const VITEST_END = /^\s*(?:⎯{5,}|Test Files\s)/;
/** What ends one of our own suites: the next case, and the totals. */
const OWN_END = /^(?:✓ |\d+ (?:actions|layouts|broken)\b|Every screen)/;

/** The failures that a suite wrote in its log, each with what it said of it. */
export function failuresIn(log: string): Array<Failure> {
  const isVitest = /^\s*Test Files\s/m.test(stripVTControlCharacters(log));
  const [start, end] = isVitest ? [VITEST, VITEST_END] : [OWN, OWN_END];
  const found: Array<{ title: string; lines: Array<string> }> = [];
  let open = false;
  for (const raw of stripVTControlCharacters(log).split("\n")) {
    const line = raw.trimEnd();
    const title = start.exec(line)?.[1];
    const last = found.at(-1);
    if (title !== undefined) {
      found.push({ title, lines: [] });
      open = true;
    } else if (open && last !== undefined) {
      open = !end.test(line);
      if (open) {
        last.lines.push(line);
      }
    }
  }
  const texts = new Map<string, string>();
  for (const { title, lines } of found) {
    const text = clip(lines);
    // Vitest writes the titles of failures with the same cause below each other, and the cause once.
    texts.set(title, texts.get(title) || text);
  }
  return [...texts].map(([title, text]) => ({ title, text }));
}

/** The end of a log that names no case, such as the lint errors of `npm run check`. */
export function endOf(log: string): string {
  const lines = stripVTControlCharacters(log).split("\n").filter(Boolean);
  return clip(lines.slice(-LINES));
}

function clip(lines: ReadonlyArray<string>): string {
  const said = lines
    .map((line) => (line.length > WIDTH ? `${line.slice(0, WIDTH)}…` : line))
    .join("\n")
    .replaceAll(/\n{2,}/g, "\n")
    .trim()
    .split("\n");
  return [...said.slice(0, LINES), ...(said.length > LINES ? ["…"] : [])].join("\n");
}

/** Where a job leaves its failures for who reads the run, beside its receipts. */
const SAVED = "failures.json";

export function saveFailures(folder: string, failures: ReadonlyArray<Failure>): void {
  writeFileSync(join(folder, SAVED), JSON.stringify(failures));
}

export function savedFailures(folder: string): Array<Failure> {
  const path = join(folder, SAVED);
  const read: unknown = existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : [];
  return Array.isArray(read)
    ? read
        .filter(isJsonObject)
        .map((one) => ({ title: String(one["title"]), text: String(one["text"]) }))
    : [];
}

/** Each failure once, also when several machines had it. */
export const shown = (failures: ReadonlyArray<Failure>) =>
  [...new Set(failures.map(({ title, text }) => `### ${title}\n\n\`\`\`\n${text}\n\`\`\`\n`))].join(
    "\n",
  );
