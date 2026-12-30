import type { AgentTopic } from "../clients/pi-roam/shared/agent-row.ts";

export const GROUPS = [
  { state: "yours", heading: "Needs you", words: "needs you" },
  { state: "open", heading: "Open", words: "open" },
  { state: "later", heading: "Later", words: "later" },
  { state: "done", heading: "Done", words: "done" },
] as const;

type Topics = { readonly at: number; readonly list: ReadonlyArray<AgentTopic> };

// agent-default (not a user rule): 2026-12-27 — a conversation about one thing says where it stands by itself.
const FROM = 2;

export const hasTopics = (topics: Topics | undefined): topics is Topics =>
  topics !== undefined && topics.list.length >= FROM;

/** How many topics are in each state, such as "1 needs you · 2 open", or only in the first `most` states that have any; what is done only counts when nothing else is left. */
export function topicsLine(topics: ReadonlyArray<AgentTopic>, most?: number): string {
  const left = GROUPS.flatMap(({ state, words }) => {
    const count = topics.filter((topic) => topic.state === state).length;
    return count === 0 || state === "done" ? [] : [`${count} ${words}`];
  });
  return left.length === 0 ? "All done" : left.slice(0, most).join(" · ");
}
