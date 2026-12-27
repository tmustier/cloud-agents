import type { AgentTopic } from "../clients/pi-roam/agent-row.ts";

export const GROUPS = [
  { state: "yours", heading: "For you", words: "for you" },
  { state: "open", heading: "Open", words: "open" },
  { state: "later", heading: "For later", words: "for later" },
  { state: "done", heading: "Done", words: "done" },
] as const;

/** How many topics are in each state, such as "1 for you · 2 open"; what is done only counts when nothing else is left. */
export function topicsLine(topics: ReadonlyArray<AgentTopic>): string {
  const left = GROUPS.flatMap(({ state, words }) => {
    const count = topics.filter((topic) => topic.state === state).length;
    return count === 0 || state === "done" ? [] : [`${count} ${words}`];
  });
  return left.length === 0 ? "All done" : left.join(" · ");
}
