import { rowsOf } from "../clients/pi-roam/chat-model.ts";
import { IDLE } from "./timeline.ts";
import type { TimelineEntry } from "./timeline.ts";

/** What a conversation came to since its agent was last asked for something. */
export type SinceAsked = {
  /** Undefined when nobody ever wrote to it, such as an agent that only a schedule wakes. */
  asked?: TimelineEntry;
  /** The calls that sent something in the last run that did, with their results. */
  sent: Array<TimelineEntry>;
  /** The last answer to a person, or to an agent when no person got one. */
  answer?: TimelineEntry;
};

const SENDS: ReadonlySet<string> = new Set(["send_file", "ui", "show_map", "show_change"]);

const hasCall = ({ parts }: TimelineEntry) => parts.some(({ type }) => type === "tool_call");

function sendsIn(entry: TimelineEntry): Array<TimelineEntry> {
  const parts = entry.parts.filter(
    (part) => (part.type === "tool_call" || part.type === "tool_result") && SENDS.has(part.name),
  );
  return parts.length === 0 ? [] : [{ ...entry, parts }];
}

/** The entry among `entries` that holds the last answer to a person. */
function answerIn(entries: ReadonlyArray<TimelineEntry>): TimelineEntry | undefined {
  const answers = rowsOf(entries, IDLE).flatMap((row) => (row.kind === "answer" ? [row] : []));
  const found = answers.findLast(({ to }) => to === undefined) ?? answers.at(-1);
  return entries.find(({ id }) => found?.key.startsWith(`${id}-`) === true);
}

/**
 * Reads a conversation from its newest entry back to the last message from a person. A helper's work is asked for by
 * another agent, so there that agent's message counts too.
 */
export async function sinceAsked(
  newestFirst: AsyncIterable<TimelineEntry>,
  isHelper: boolean,
): Promise<SinceAsked> {
  const spoken: Array<TimelineEntry> = [];
  const sent: Array<TimelineEntry> = [];
  let asked: TimelineEntry | undefined;
  let isSentWhole = false;
  for await (const entry of newestFirst) {
    if (entry.role === "user") {
      spoken.unshift(entry);
      const { source } = entry;
      if (source === undefined || source === "user" || (isHelper && source === "agent")) {
        asked = entry;
        break;
      }
    } else if (entry.role === "assistant" && !hasCall(entry)) {
      if (entry.error === undefined) {
        spoken.unshift(entry);
        isSentWhole = sent.length > 0;
      }
    } else if (!isSentWhole) {
      sent.unshift(...sendsIn(entry));
    }
  }
  const answer = answerIn(spoken);
  return { ...(asked && { asked }), sent, ...(answer && { answer }) };
}
