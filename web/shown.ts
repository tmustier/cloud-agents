import type { AgentAsk, AskOption, ShownFile } from "../clients/pi-roam/agent-row.ts";
import { filesIn } from "../clients/pi-roam/chat-model.ts";
import type { AskedWith, Shown, Turn } from "../clients/pi-roam/chat-model.ts";
import type { TimelineFile } from "../src/timeline.ts";
import { isLivePage } from "../src/live-page.ts";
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
  /** What every question of the chat showed, by its words. */
  asked: ReadonlyMap<string, AskedWith>;
  /** The questions that show it themselves: they are open, or their answer has it beside it. */
  elsewhere: ReadonlySet<string>;
  /** The files that an open question shows. */
  files: ReadonlySet<string>;
};

export const NONE_ASKED: AskedNow = { asked: new Map(), elsewhere: new Set(), files: new Set() };

export function askedNow(
  rows: ReadonlyArray<Shown | Turn>,
  open: ReadonlyArray<AgentAsk>,
): AskedNow {
  const answered = rows.flatMap((row) =>
    row.kind === "message" ? answeredIn(row.text).answered.map(({ question }) => question) : [],
  );
  return {
    asked: new Map(
      rows.flatMap((row) =>
        row.kind === "made" ? row.asked.map((one) => [one.question, one] as const) : [],
      ),
    ),
    elsewhere: new Set([...answered, ...open.map(({ question }) => question)]),
    files: new Set(open.flatMap((ask) => filesIn(askedOf(ask)).map(({ id }) => id))),
  };
}
