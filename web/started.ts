import { signOf } from "../clients/pi-roam/shared/agent-groups.ts";
import type { Mark } from "../clients/pi-roam/shared/agent-groups.ts";
import type { AgentNode } from "../clients/pi-roam/shared/agent-tree.ts";
import type { AgentRow } from "../clients/pi-roam/shared/agent-row.ts";
import { needsOwner } from "../clients/pi-roam/shared/needs-owner.ts";

/** What the agents below one are up to, in a few words. */
export function startedWords(below: ReadonlyArray<AgentRow>): string {
  const { value, about } = startedSummary(below);
  return about === undefined ? value : `${value} · ${about}`;
}

/** As `startedWords`, with how many they are apart. */
export function startedSummary(below: ReadonlyArray<AgentRow>) {
  const count = (of: (agent: AgentRow) => boolean, words: string) => {
    const found = below.filter(of).length;
    return found === 0 ? [] : [`${found} ${words}`];
  };
  const asking = below.filter((agent) => agent.needsYou !== undefined).length;
  const about = [
    ...count((agent) => agent.status === "running" && agent.retry === undefined, "working"),
    ...count((agent) => agent.retry !== undefined, "retrying"),
    ...(asking === 0 ? [] : [`${asking} ${asking === 1 ? "asks" : "ask"} you`]),
  ].join(" · ");
  return {
    value: below.length === 1 ? "1 agent" : `${below.length} agents`,
    about: about === "" ? undefined : about,
  };
}

// agent-default (not a user rule): 2026-12-30 — how many agents a line opens to in place; more have a page of their own.
export const FEW = 8;

/** The page of every agent below `id`. */
export const startedPath = (id: string): string => `/a/${id}/agents`;

// What is over has one place, landed or not, so that its times read in order.
const FIRST: ReadonlyArray<ReadonlyArray<Mark>> = [
  ["needsYou"],
  ["failed"],
  ["working"],
  ["retrying"],
  ["waiting"],
  ["unread"],
  ["done", "none"],
];

const placeOf = (node: AgentNode) => FIRST.findIndex((marks) => marks.includes(signOf(node)));

/** The newest first: by when it last did something, or by its start while it works, so that rows at work keep their places. */
const orderAt = ({ agent }: AgentNode) =>
  agent.status === "running" ? agent.createdAt : agent.updatedAt;
const newestFirst = (a: AgentNode, b: AgentNode) => orderAt(b) - orderAt(a);

export const childOrder = (a: AgentNode, b: AgentNode) =>
  placeOf(a) - placeOf(b) || newestFirst(a, b);

export type StartedKind = "needsYou" | "working" | "waiting" | "unread" | "finished";

export const KINDS: ReadonlyArray<{ kind: StartedKind; heading: string }> = [
  { kind: "needsYou", heading: "Needs you" },
  { kind: "working", heading: "Working" },
  { kind: "waiting", heading: "Waiting" },
  { kind: "unread", heading: "Unread" },
  { kind: "finished", heading: "Finished" },
];

function kindOf(alone: AgentNode, now: number): StartedKind {
  if (needsOwner(alone, now)) {
    return "needsYou";
  }
  switch (signOf(alone)) {
    case "needsYou":
    case "failed":
      return "needsYou";
    case "working":
    case "retrying":
      return "working";
    case "waiting":
      return "waiting";
    case "unread":
      return "unread";
    case "done":
    case "none":
      return "finished";
  }
}

/** Each of `agents` by itself, whatever those it started are up to, under what it is up to and the newest first. */
export function byKind(
  agents: ReadonlyArray<AgentRow>,
  now: number,
): ReadonlyMap<StartedKind, ReadonlyArray<AgentNode>> {
  const alone = agents.map((agent): AgentNode => ({ agent, children: [] })).toSorted(newestFirst);
  return Map.groupBy(alone, (node) => kindOf(node, now));
}
