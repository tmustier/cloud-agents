import { isAwaiting, signOf } from "../clients/pi-roam/agent-groups.ts";
import type { AgentRow } from "../clients/pi-roam/agent-row.ts";
import { familyOf, lastActive, treeOf } from "../clients/pi-roam/agent-tree.ts";
import type { AgentNode } from "../clients/pi-roam/agent-tree.ts";
import { isBack, isPutOff } from "../clients/pi-roam/later.ts";
import { isOff } from "../clients/pi-roam/schedule-label.ts";
import { moveOf } from "../clients/pi-roam/whose-move.ts";

/** The list's sections in their order: by whose move it is, as `whose-move.ts` has it, and what stands apart from that. */
export const SECTIONS = [
  { name: "needsYou", heading: "Needs you" },
  { name: "pinned", heading: "Pinned" },
  { name: "working", heading: "Working" },
  { name: "new", heading: "New" },
  { name: "waiting", heading: "Waiting" },
  { name: "done", heading: "Done" },
  { name: "standing", heading: "Standing" },
  { name: "shared", heading: "Shared with you" },
  { name: "later", heading: "Later" },
  { name: "archived", heading: "Archived" },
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

/** Whether a family waits for nothing but a time that is far off. */
function sleepsLong(family: ReadonlyArray<AgentRow>, now: number): boolean {
  const isWatching = family.some(({ watches = [] }) => watches.length > 0);
  return !isWatching && nextOf(family) - now > QUIET_MS;
}

const nextOf = (family: ReadonlyArray<AgentRow>): number =>
  Math.min(...family.flatMap(({ schedules = [] }) => schedules.map(({ nextAt }) => nextAt)));

/** When a family that is out of sight comes back by itself; undefined when that hangs on what it has to say. */
export function dueOf(node: AgentNode): number | undefined {
  const { later } = node.agent;
  const family = familyOf(node);
  const next = nextOf(family);
  return later === undefined ? (Number.isFinite(next) ? next : undefined) : later.until;
}

function sectionOf(node: AgentNode, now: number): SectionName {
  const { agent } = node;
  if (agent.archivedAt !== undefined) {
    return "archived";
  }
  if (agent.access !== undefined) {
    return "shared";
  }
  const family = familyOf(node);
  if (isPutOff(agent, family, now)) {
    return "later";
  }
  const sign = signOf(node);
  if (sign === "needsYou" || sign === "failed") {
    return "needsYou";
  }
  if (family.some(({ pinned }) => pinned === true)) {
    return "pinned";
  }
  if (sign === "working" || sign === "retrying") {
    return "working";
  }
  if (sign === "unread" || isBack(agent, family, now)) {
    return "new";
  }
  if (isAwaiting(node)) {
    return sleepsLong(family, now) ? "later" : "waiting";
  }
  return family.some((one) => moveOf(one).state === "standing") ? "standing" : "done";
}

const treesOf = (agents: ReadonlyArray<AgentRow>): ReadonlyArray<AgentNode> => [
  ...treeOf(agents.filter(({ archivedAt }) => archivedAt === undefined)),
  ...treeOf(agents.filter(({ archivedAt }) => archivedAt !== undefined)),
];

/** Whether `kept` still holds an agent in `kept.section` when its live state would place it in `section`. */
export function keepsSection(kept: Kept | undefined, id: string, section: SectionName): boolean {
  return (
    kept?.id === id &&
    (kept.section === "new" || kept.section === "working") &&
    (section === "new" || section === "waiting" || section === "done" || section === "standing")
  );
}

export function keep(
  agents: ReadonlyArray<AgentRow>,
  id: string,
  now = Date.now(),
): Kept | undefined {
  const node = treesOf(agents).find((one) => one.agent.id === id);
  return node && { id, section: sectionOf(node, now) };
}

/** When a family last did something, or came back into sight. */
const lastNews = (node: AgentNode): number =>
  Math.max(lastActive(node), node.agent.later?.until ?? 0);

const lastAsked = ({ agent }: AgentNode) => agent.askedAt ?? agent.createdAt;

/** Whether nothing happened in a family for days. */
function isResting(node: AgentNode, section: SectionName, now: number): boolean {
  const family = familyOf(node);
  const last = Math.max(lastActive(node), ...family.map(({ seenAt = 0 }) => seenAt));
  return section === "done" && now - last > QUIET_MS;
}

/**
 * Every agent with those it started, in the section of whose move it is. In one, those with news come newest first,
 * and the others as the person last wrote to them; a schedule that went wrong comes before those that work.
 */
export function sectionsOf(
  agents: ReadonlyArray<AgentRow>,
  now: number,
  kept?: Kept,
): Array<Section> {
  const placed = treesOf(agents).map((node) => {
    const section = sectionOf(node, now);
    const isKept = kept !== undefined && keepsSection(kept, node.agent.id, section);
    return { node, section: isKept ? kept.section : section };
  });
  const isAmiss = (node: AgentNode) =>
    familyOf(node).some(({ schedules = [] }) => isOff(schedules, now));
  return SECTIONS.flatMap(({ name, heading }) => {
    const byNews = name === "new" || name === "done" || name === "archived";
    const all = placed
      .filter(({ section }) => section === name)
      .map(({ node }) => node)
      .toSorted((a, b) => (byNews ? lastNews(b) - lastNews(a) : lastAsked(b) - lastAsked(a)))
      .toSorted((a, b) => (name === "standing" ? Number(isAmiss(b)) - Number(isAmiss(a)) : 0))
      .toSorted((a, b) =>
        name === "later" ? (dueOf(a) ?? Number.MAX_VALUE) - (dueOf(b) ?? Number.MAX_VALUE) : 0,
      );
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
    .filter(({ name }) => name !== "archived" && name !== "shared")
    .flatMap((section) => [...section.nodes, ...section.resting])
    .toSorted((a, b) => lastAsked(b) - lastAsked(a));
  const found = new Map<string | undefined, InProject>();
  for (const { agent } of nodes) {
    const { id, name } = agent.project ?? { id: undefined, name: "No project" };
    found.set(id, { id, name, count: (found.get(id)?.count ?? 0) + 1 });
  }
  return [...found.values()];
}
