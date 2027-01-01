import type { Shown, Turn } from "../clients/pi-roam/shared/chat-model.ts";

/** How much of a conversation's top its bar covers, on a phone. */
export const underBar = (scroller: Element) =>
  Number.parseFloat(getComputedStyle(scroller).scrollPaddingTop) || 0;

// agent-default (not a user rule): 2027-01-01 — what led to an answer takes at most this part of the screen above it.
const BEFORE_ANSWER = 0.4;
// agent-default (not a user rule): 2027-01-01
const ABOVE = 12;
// agent-default (not a user rule): 2027-01-01 — what shows of something taller above an answer: the last lines of a long message.
const PEEK = 80;

type Rows = ReadonlyArray<Shown | Turn>;
type Said = Extract<Shown, { kind: "answer" }>;

/** An answer that only other agents asked for: the owner reads along. */
const isToAgents = (row: Said): boolean => row.to !== undefined;

/** What can come after an answer without being the next thing its reader has to see. */
const isAside = (row: Shown | Turn, busy: boolean): boolean =>
  row.kind === "made" ||
  row.kind === "event" ||
  row.kind === "report" ||
  (row.kind === "answer" && isToAgents(row)) ||
  (row.kind === "message" && row.agent !== undefined) ||
  (!busy && (row.kind === "turn" || row.kind === "steps"));

export type Answers = {
  readonly keys: ReadonlyArray<string>;
  /** The one that the chat ends with, unless a question of the reader's, a failure or work in progress comes after it. */
  readonly last: string | undefined;
};

/** The answers of a chat, by their keys. */
export function answersIn(rows: Rows, busy: boolean): Answers {
  const answers = rows.filter((row) => row.kind === "answer");
  const last = answers.findLast((row) => !isToAgents(row)) ?? answers.at(-1);
  const isLast =
    last !== undefined && rows.slice(rows.indexOf(last) + 1).every((row) => isAside(row, busy));
  return { keys: answers.map(({ key }) => key), last: isLast ? last.key : undefined };
}

/** Where to begin reading at `answer`: with what was asked above it, in the coordinates of the window. */
export function startOfExchange(scroller: Element, answer: Element): number {
  const { top } = answer.getBoundingClientRect();
  const most = (scroller.clientHeight - underBar(scroller)) * BEFORE_ANSWER;
  let start = top;
  for (
    let before = answer.previousElementSibling;
    before !== null && !before.classList.contains("spoken");
    before = before.previousElementSibling
  ) {
    const isAsked = before.classList.contains("said") || before.matches("[data-kind=prompt]");
    const from = before.getBoundingClientRect().top;
    if (top - from > most) {
      return Math.min(start - ABOVE, top - PEEK);
    }
    start = from;
    if (isAsked) {
      break;
    }
  }
  return start - ABOVE;
}
