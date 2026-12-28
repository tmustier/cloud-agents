import { signOf } from "../clients/pi-roam/agent-groups.ts";
import type { Mark } from "../clients/pi-roam/agent-groups.ts";
import type { AgentNode } from "../clients/pi-roam/agent-tree.ts";
import type { AgentRow } from "../clients/pi-roam/agent-row.ts";

/** What the agents below one are up to, in a few words. */
export function startedWords(below: ReadonlyArray<AgentRow>): string {
  const count = (of: (agent: AgentRow) => boolean, words: string) => {
    const found = below.filter(of).length;
    return found === 0 ? [] : [`${found} ${words}`];
  };
  const asking = below.filter((agent) => agent.needsYou !== undefined).length;
  return [
    below.length === 1 ? "1 agent" : `${below.length} agents`,
    ...count((agent) => agent.status === "running" && agent.retry === undefined, "working"),
    ...count((agent) => agent.retry !== undefined, "held up"),
    ...(asking === 0 ? [] : [`${asking} ${asking === 1 ? "asks" : "ask"} you`]),
  ].join(" · ");
}

const FIRST: ReadonlyArray<Mark> = [
  "needsYou",
  "failed",
  "working",
  "retrying",
  "waiting",
  "unread",
  "done",
  "none",
];

export const childOrder = (a: AgentNode, b: AgentNode) =>
  FIRST.indexOf(signOf(a)) - FIRST.indexOf(signOf(b));
