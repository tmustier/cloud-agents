import { filesIn, rowsOf, withTurns } from "../clients/pi-roam/shared/chat-model.ts";
import type { Made } from "../clients/pi-roam/shared/chat-model.ts";
import { isLivePage } from "./live-page.ts";
import { MAP_VIEW_TYPE } from "./map-view.ts";
import { DESKTOP_VIEW_TYPE } from "./work-views.ts";
import { IDLE } from "./timeline.ts";
import type { TimelineEntry } from "./timeline.ts";

/** What a conversation came to since its agent was last asked for something. */
export type SinceAsked = {
  /** What the last run before `asked` that showed something sent, when nothing since shows anything. */
  before: Array<TimelineEntry>;
  /** Undefined when nobody ever wrote to it, such as an agent that only a schedule wakes. */
  asked?: TimelineEntry;
  /** The calls that sent something in the last run that did, with their results. */
  sent: Array<TimelineEntry>;
  /** That run ended before the one that gave `answer`. */
  isSentBefore?: true;
  /** The last answer to a person, or to an agent when no person got one. */
  answer?: TimelineEntry;
};

const SENDS: ReadonlySet<string> = new Set(["send_file", "ui", "show_map", "show_change"]);
// agent-default (not a user rule): 2026-12-29 — "Release it" and a question or two about a drawing leave it what the talk is about; much older ones rarely are.
const MOST_MESSAGES_BACK = 3;

const isPerson = ({ role, source }: TimelineEntry) =>
  role === "user" && (source === undefined || source === "user");

const isRunsEnd = ({ role, parts, error }: TimelineEntry) =>
  role === "assistant" && error === undefined && !parts.some(({ type }) => type === "tool_call");

/** What the calls among `entries` sent. */
export const madeIn = (entries: ReadonlyArray<TimelineEntry>): Made | undefined =>
  withTurns(rowsOf(entries, IDLE), false).findLast((row) => row.kind === "made");

export const canBeSeen = ({ contentType }: { contentType: string }) =>
  /^(?:image|video)\//.test(contentType) ||
  isLivePage(contentType) ||
  [MAP_VIEW_TYPE, DESKTOP_VIEW_TYPE].includes(contentType);

function showsAnything(entries: ReadonlyArray<TimelineEntry>): boolean {
  const made = madeIn(entries);
  return (
    made !== undefined &&
    (made.changes.length > 0 || [...made.files, ...made.asked.flatMap(filesIn)].some(canBeSeen))
  );
}

/** The calls that sent something in the last run that did, gathered from the newest entry back. */
class Sends {
  readonly entries: Array<TimelineEntry> = [];
  readonly #shownIn = new Set<string>();
  #isWhole = false;

  add(entry: TimelineEntry): void {
    if (this.#isWhole) {
      return;
    }
    if (isRunsEnd(entry)) {
      if (this.entries.length > 0 && madeIn(this.entries) !== undefined) {
        this.#isWhole = true;
      } else {
        this.entries.length = 0;
        this.#shownIn.clear();
      }
    } else {
      const parts = entry.parts.filter((part) => this.#isSend(part));
      if (parts.length > 0) {
        this.entries.unshift({ ...entry, parts });
      }
    }
  }

  #isSend(part: TimelineEntry["parts"][number]): boolean {
    if (part.type === "tool_result" && part.name === "ask_owner" && /^Shown: /m.test(part.text)) {
      this.#shownIn.add(part.callId);
    }
    return (
      (part.type === "tool_call" || part.type === "tool_result") &&
      (SENDS.has(part.name) || this.#shownIn.has(part.callId))
    );
  }
}

/** The entry among `entries` that holds the last answer to a person. */
function answerIn(entries: ReadonlyArray<TimelineEntry>): TimelineEntry | undefined {
  const answers = rowsOf(entries, IDLE).flatMap((row) =>
    row.kind === "answer" && !row.sentBack ? [row] : [],
  );
  let person: number | undefined;
  let last: number | undefined;
  for (const { key, to } of answers) {
    const id = Number(key.split("-")[0]);
    if (id !== last && to === undefined) {
      person = id;
    }
    last = id;
  }
  return entries.find(({ id }) => id === (person ?? last));
}

/**
 * Reads a conversation from its newest entry back to the last message from a person, and a few messages further when
 * nothing since then can be seen. A helper's work is asked for by another agent, so there that agent's message counts
 * too. What it said after `newsThrough` is no news, and so not the answer.
 */
export async function sinceAsked(
  newestFirst: AsyncIterable<TimelineEntry>,
  isHelper: boolean,
  newsThrough = Number.POSITIVE_INFINITY,
): Promise<SinceAsked> {
  const spoken: Array<TimelineEntry> = [];
  const sent = new Sends();
  let before = new Sends();
  let asked: TimelineEntry | undefined;
  let back = 0;
  for await (const entry of newestFirst) {
    const isAsk = isPerson(entry) || (isHelper && entry.source === "agent");
    if (asked === undefined) {
      if (entry.role === "user" || (isRunsEnd(entry) && entry.id <= newsThrough)) {
        spoken.unshift(entry);
      }
      sent.add(entry);
      if (isAsk) {
        asked = entry;
        if (showsAnything(sent.entries)) {
          break;
        }
      }
      continue;
    }
    before.add(entry);
    if (isRunsEnd(entry) || isAsk) {
      if (showsAnything(before.entries)) {
        break;
      }
      before = new Sends();
    }
    if (isAsk) {
      back++;
      if (back === MOST_MESSAGES_BACK) {
        break;
      }
    }
  }
  const answer = answerIn(spoken);
  const lastSent = sent.entries.at(-1);
  const isSentBefore =
    lastSent !== undefined &&
    answer !== undefined &&
    spoken.some((entry) => isRunsEnd(entry) && entry.id > lastSent.id && entry.id < answer.id);
  return {
    before: showsAnything(before.entries) ? before.entries : [],
    ...(asked && { asked }),
    sent: sent.entries,
    ...(isSentBefore && { isSentBefore }),
    ...(answer && { answer }),
  };
}
