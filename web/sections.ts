import { signOf } from "../clients/pi-roam/agent-groups.ts";
import type { AgentRow } from "../clients/pi-roam/agent-row.ts";
import { familyOf, lastActive, treeOf } from "../clients/pi-roam/agent-tree.ts";
import type { AgentNode } from "../clients/pi-roam/agent-tree.ts";
import { isBack, isPutOff } from "../clients/pi-roam/later.ts";
import { isMissed } from "../clients/pi-roam/schedule-label.ts";
import type { ScheduleRow } from "../clients/pi-roam/schedule-label.ts";
import { awaitedBy } from "../clients/pi-roam/awaited.ts";
import { moveOf } from "../clients/pi-roam/whose-move.ts";
import { isOwnWork } from "./scheduled.ts";

/**
 * The list's sections in their order: by whose move it is, as `whose-move.ts` has it, and what stands apart from that.
 * What only a time or news brings back is under Scheduled instead (`timelineOf`), and what is over for good in the Archive.
 */
export const SECTIONS = [
  { name: "pinned", heading: "Pinned" },
  { name: "needsYou", heading: "Needs you" },
  { name: "ready", heading: "Ready" },
  { name: "working", heading: "Working" },
  { name: "done", heading: "Done" },
  { name: "shared", heading: "Shared with you" },
] as const;

export type SectionName = (typeof SECTIONS)[number]["name"];

export type Section = {
  readonly name: SectionName;
  readonly heading: string;
  readonly nodes: ReadonlyArray<AgentNode>;
  /** What has been quiet for days. */
  readonly resting: ReadonlyArray<AgentNode>;
};

/** The agent on screen and the section it was in when it was opened, which reading it doesn't take it out of. */
export type Kept = { readonly id: string; readonly section: SectionName };

// The owner's number: "maybe try 3 days".
const QUIET_MS = 3 * 24 * 3_600_000;

/** Whether an agent goes on by itself with what it is in the middle of: on news from GitHub, or on a look at its own work. */
export const isInMiddle = (agent: AgentRow): boolean =>
  awaitedBy(agent).watches.length > 0 ||
  (agent.schedules ?? []).some((row) => isOwnWork(agent, row));

/**
 * The run that a family missed, which nobody but its owner can see to. A script that failed is its agent's to mend:
 * that wakes it, and it asks when it can't.
 */
export function missedIn(
  node: AgentNode,
  now: number,
): { agent: AgentRow; schedule: ScheduleRow } | undefined {
  for (const agent of familyOf(node)) {
    const schedule = agent.schedules?.find((row) => isMissed(row, now));
    if (schedule !== undefined) {
      return { agent, schedule };
    }
  }
  return undefined;
}

/** Whether it is its owner's move. */
export function needsOwner(node: AgentNode, now: number): boolean {
  const sign = signOf(node);
  return sign === "needsYou" || sign === "failed" || missedIn(node, now) !== undefined;
}

function sectionOf(node: AgentNode, now: number): SectionName | undefined {
  const { agent } = node;
  if (agent.archivedAt !== undefined) {
    return undefined;
  }
  if (agent.access !== undefined) {
    return "shared";
  }
  const family = familyOf(node);
  if (isPutOff(agent, family, now)) {
    return undefined;
  }
  if (family.some(({ pinned }) => pinned === true)) {
    return "pinned";
  }
  if (needsOwner(node, now)) {
    return "needsYou";
  }
  const sign = signOf(node);
  if (sign === "unread" || isBack(agent, family, now)) {
    return "ready";
  }
  if (sign === "working" || sign === "retrying" || family.some(isInMiddle)) {
    return "working";
  }
  return family.some((one) => ["standing", "waiting"].includes(moveOf(one).state))
    ? undefined
    : "done";
}

export const treesOf = (agents: ReadonlyArray<AgentRow>): ReadonlyArray<AgentNode> => [
  ...treeOf(agents.filter(({ archivedAt }) => archivedAt === undefined)),
  ...treeOf(agents.filter(({ archivedAt }) => archivedAt !== undefined)),
];

/** Whether `kept` still holds an agent in `kept.section` when its live state would place it in `section`. */
export function keepsSection(
  kept: Kept | undefined,
  id: string,
  section: SectionName | undefined,
): boolean {
  return (
    kept?.id === id &&
    (kept.section === "ready" || kept.section === "working") &&
    (section === undefined || section === "ready" || section === "done")
  );
}

export function keep(
  agents: ReadonlyArray<AgentRow>,
  id: string,
  now = Date.now(),
): Kept | undefined {
  const node = treesOf(agents).find((one) => one.agent.id === id);
  const section = node && sectionOf(node, now);
  return section === undefined ? undefined : { id, section };
}

/** When a family last did something, or came back into sight. */
const lastNews = (node: AgentNode): number =>
  Math.max(lastActive(node), node.agent.later?.until ?? 0);

const lastAsked = ({ agent }: AgentNode) => agent.askedAt ?? agent.createdAt;

const isAtRest = (node: AgentNode): boolean =>
  familyOf(node).every(({ status }) => status !== "running");

export const archivedAtOf = (node: AgentNode): number =>
  Math.max(...familyOf(node).map(({ archivedAt = 0 }) => archivedAt));

/** Whether nothing happened in a family for days. */
function isResting(node: AgentNode, section: SectionName, now: number): boolean {
  const family = familyOf(node);
  const last = Math.max(lastActive(node), ...family.map(({ seenAt = 0 }) => seenAt));
  return section === "done" && now - last > QUIET_MS;
}

/**
 * Every agent with those it started, in the section of whose move it is. One that rests until a time is under
 * Scheduled alone, unless it needs attention, runs, or has something unread.
 */
export function sectionsOf(
  agents: ReadonlyArray<AgentRow>,
  now: number,
  kept?: Kept,
): Array<Section> {
  const placed = treesOf(agents).flatMap((node) => {
    const section = sectionOf(node, now);
    const isKept = kept !== undefined && keepsSection(kept, node.agent.id, section);
    const placedSection = isKept ? kept.section : section;
    return placedSection === undefined ? [] : [{ node, section: placedSection }];
  });
  return SECTIONS.flatMap(({ name, heading }) => {
    const byNews = name === "ready" || name === "done";
    const all = placed
      .filter(({ section }) => section === name)
      .map(({ node }) => node)
      .toSorted((a, b) => (byNews ? lastNews(b) - lastNews(a) : lastAsked(b) - lastAsked(a)))
      .toSorted((a, b) => (name === "working" ? Number(isAtRest(a)) - Number(isAtRest(b)) : 0));
    const resting = all.filter((node) => node.agent.id !== kept?.id && isResting(node, name, now));
    const nodes = all.filter((node) => !resting.includes(node));
    return all.length === 0 ? [] : [{ name, heading, nodes, resting }];
  });
}

/** A project that agents in the list are in, or none, with how many families are in it. */
export type InProject = {
  readonly id: string | undefined;
  readonly name: string;
  readonly count: number;
};

export const inProject = (node: AgentNode, id: string | undefined): boolean =>
  node.agent.project?.id === id;

/** The projects of the agents in `sections`, the one the person last wrote in first. */
export function projectsIn(sections: ReadonlyArray<Section>): Array<InProject> {
  const nodes = sections
    .filter(({ name }) => name !== "shared")
    .flatMap((section) => [...section.nodes, ...section.resting])
    .toSorted((a, b) => lastAsked(b) - lastAsked(a));
  const found = new Map<string | undefined, InProject>();
  for (const { agent } of nodes) {
    const { id, name } = agent.project ?? { id: undefined, name: "No project" };
    found.set(id, { id, name, count: (found.get(id)?.count ?? 0) + 1 });
  }
  return [...found.values()];
}

/** The archived families, the one put away last first. */
export const archivedIn = (agents: ReadonlyArray<AgentRow>): Array<AgentNode> =>
  treeOf(agents.filter(({ archivedAt }) => archivedAt !== undefined)).toSorted(
    (a, b) => archivedAtOf(b) - archivedAtOf(a) || lastNews(b) - lastNews(a),
  );
