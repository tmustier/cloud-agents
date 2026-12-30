import type { AgentAsk, AskOption, ShownFile } from "../clients/pi-roam/shared/agent-row.ts";
import { filesIn } from "../clients/pi-roam/shared/chat-model.ts";
import type { AskedWith, Made, Shown, Turn } from "../clients/pi-roam/shared/chat-model.ts";
import type { TimelineFile } from "../src/timeline.ts";
import { isLivePage } from "../src/live-page.ts";
import { uiViewKind } from "../src/ui-views.ts";
import { answeredIn } from "./answered.ts";

/** Whether its options are looked at one by one, each with what it shows. */
export const isWeighed = ({ options }: Pick<AgentAsk, "options">): boolean =>
  options.some(({ shows }) => shows !== undefined);

export const hasShown = (ask: Pick<AgentAsk, "options" | "shows">): boolean =>
  ask.shows !== undefined || isWeighed(ask);

/** The option to look at first: the agent's pick. */
export const firstOf = ({ options, pick }: Pick<AgentAsk, "options" | "pick">): number =>
  Math.max(
    options.findIndex(({ label }) => label === pick),
    0,
  );

export type Leaf = { key: string; file: ShownFile | undefined; at: ReadonlyArray<number> };

/** What `options` show, each thing once: neighbours that show the same page share it. */
export function leavesOf(options: ReadonlyArray<Pick<AskOption, "label" | "shows">>): Array<Leaf> {
  const leaves: Array<{ key: string; file: ShownFile | undefined; at: Array<number> }> = [];
  for (const [index, { label, shows }] of options.entries()) {
    const last = leaves.at(-1);
    if (shows !== undefined && last?.file?.id === shows.id) {
      last.at.push(index);
    } else {
      leaves.push({ key: `${label} ${shows?.id ?? ""}`, file: shows, at: [index] });
    }
  }
  return leaves;
}

const isWake = ({ kind }: Shown | Turn): boolean =>
  kind === "message" || kind === "report" || kind === "event";

/**
 * The last picture or page the agent sent since it was last woken: what a question of its is most likely about when it
 * doesn't say.
 */
export function lastSent(rows: ReadonlyArray<Shown | Turn>): TimelineFile | undefined {
  const made = rows
    .slice(rows.findLastIndex(isWake) + 1)
    .flatMap((row) => (row.kind === "made" ? [row] : []));
  const files = [
    ...made.flatMap(({ changes }) => changes.map(({ after }) => after)),
    ...made.flatMap((row) => row.files),
  ];
  return files.findLast(
    ({ contentType }) => contentType.startsWith("image/") || isLivePage(contentType),
  );
}

/** What stood behind `answer`: what the option it begins with showed, or else the whole question. */
export function shownFor(
  { shows, options }: AskedWith,
  answer: string,
): { label: string; file: ShownFile } | undefined {
  const chosen = options
    .filter(({ label }) => answer === label || answer.startsWith(`${label}, `))
    .toSorted((one, other) => other.label.length - one.label.length)[0];
  return chosen !== undefined
    ? { label: chosen.label, file: chosen.shows }
    : shows === undefined
      ? undefined
      : { label: answer, file: shows };
}

/** How `words` go on from the option `label`: also when they name it again, as an answer that is written out does. */
export function wordsAfter(label: string, words: string): string {
  const said = words.trimStart();
  const rest = said.slice(label.length);
  const isNamed =
    said.slice(0, label.length).toLowerCase() === label.toLowerCase() &&
    !/^[\p{L}\p{N}]/u.test(rest);
  if (!isNamed) {
    return said === "" ? "" : `, but ${said.replace(/^but\s+/i, "")}`;
  }
  return /^[\s,]/.test(rest) && rest.trim() !== "" ? `, ${rest.replace(/^[\s,]+/, "")}` : rest;
}

/** An option and what its owner adds to it, as one answer. */
export const withWords = (label: string, words: string): string =>
  label + wordsAfter(label, words.trim());

/** What an open question shows, as it is kept once it is closed. */
export const askedOf = ({ question, shows, options }: AgentAsk): AskedWith => ({
  question,
  shows,
  options: options.flatMap((one) =>
    one.shows === undefined ? [] : [{ label: one.label, shows: one.shows }],
  ),
});

export type AskedNow = {
  /** What the questions answered in each entry showed at the time. */
  byAnswer: ReadonlyMap<number, ReadonlyMap<string, AskedWith>>;
  /** The questions that show it themselves: they are open, or their answer has it beside it. */
  elsewhere: ReadonlySet<AskedWith>;
  /** The files that an open question shows. */
  files: ReadonlySet<string>;
};

export const NONE_ASKED: AskedNow = { byAnswer: new Map(), elsewhere: new Set(), files: new Set() };

export function askedNow(
  rows: ReadonlyArray<Shown | Turn>,
  open: ReadonlyArray<AgentAsk>,
): AskedNow {
  const latest = new Map<string, AskedWith>();
  const byAnswer = new Map<number, Map<string, AskedWith>>();
  const elsewhere = new Set<AskedWith>();
  for (const row of rows) {
    if (row.kind === "made") {
      for (const ask of row.asked) {
        latest.set(ask.question, ask);
      }
    } else if (row.kind === "message" && row.agent === undefined) {
      for (const { question } of answeredIn(row.text).answered) {
        const ask = latest.get(question);
        if (ask === undefined) {
          continue;
        }
        const batch = byAnswer.get(row.entry) ?? new Map<string, AskedWith>();
        batch.set(question, ask);
        byAnswer.set(row.entry, batch);
        elsewhere.add(ask);
        latest.delete(question);
      }
    }
  }
  for (const { question } of open) {
    const ask = latest.get(question);
    if (ask !== undefined) {
      elsewhere.add(ask);
    }
  }
  return {
    byAnswer,
    elsewhere,
    files: new Set(open.flatMap((ask) => filesIn(askedOf(ask)).map(({ id }) => id))),
  };
}

/** Keeps each interactive file in its own row when a turn folds several groups of results into one. */
export function previewRows(made: Made): Array<Made> {
  const ordinary: Array<TimelineFile> = [];
  const views: Array<TimelineFile> = [];
  const pages: Array<TimelineFile> = [];
  for (const file of made.files) {
    if (isLivePage(file.contentType)) {
      pages.push(file);
    } else if (uiViewKind(file.contentType) !== undefined) {
      views.push(file);
    } else {
      ordinary.push(file);
    }
  }
  if (views.length + pages.length === 0) {
    return [made];
  }
  const rows: Array<Made> = [];
  if (ordinary.length + made.changes.length + made.pictures.length > 0) {
    rows.push({ ...made, files: ordinary, asked: [], agents: [] });
  }
  for (const file of [...views, ...pages]) {
    rows.push({
      kind: "made",
      key: `preview-${file.id}`,
      files: [file],
      changes: [],
      pictures: [],
      asked: [],
      agents: [],
    });
  }
  if (made.asked.length + made.agents.length > 0) {
    rows.push({ ...made, key: `following-${made.key}`, changes: [], pictures: [], files: [] });
  }
  return rows;
}
