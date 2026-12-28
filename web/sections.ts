import { isAwaiting, signOf } from "../clients/pi-roam/agent-groups.ts";
import type { AgentRow } from "../clients/pi-roam/agent-row.ts";
import { familyOf, lastActive, treeOf } from "../clients/pi-roam/agent-tree.ts";
import type { AgentNode } from "../clients/pi-roam/agent-tree.ts";
import { isBack, isPutOff } from "../clients/pi-roam/later.ts";
import { isMissed, isOff } from "../clients/pi-roam/schedule-label.ts";
import type { ScheduleRow } from "../clients/pi-roam/schedule-label.ts";
import { isWorkerWatch } from "../clients/pi-roam/watch-label.ts";
import { moveOf } from "../clients/pi-roam/whose-move.ts";

/** The list's sections in their order: by whose move it is, as `whose-move.ts` has it, and what stands apart from that. */
export const SECTIONS = [
  { name: "pinned", heading: "Pinned" },
  { name: "needsYou", heading: "Needs you" },
  { name: "ready", heading: "Ready" },
  { name: "working", heading: "Working" },
  { name: "waiting", heading: "Waiting" },
  { name: "done", heading: "Done" },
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

/** Whether a family has a repeating schedule or a Cloudflare Worker watch. */
export function hasStanding(family: ReadonlyArray<AgentRow>): boolean {
  return family.some(
    ({ watches = [], schedules = [] }) =>
      watches.some(isWorkerWatch) || schedules.some(({ time }) => !("once" in time)),
  );
}

/** Whether a family has a schedule that missed its last run or whose script failed. */
export function isAmiss(node: AgentNode, now: number): boolean {
  return familyOf(node).some(({ schedules = [] }) => isOff(schedules, now));
}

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
    return "archived";
  }
  if (agent.access !== undefined) {
    return "shared";
  }
  const family = familyOf(node);
  if (isPutOff(agent, family, now)) {
    return "later";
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
  if (sign === "working" || sign === "retrying") {
    return "working";
  }
  if (isAwaiting(node)) {
    return sleepsLong(family, now) ? "later" : "waiting";
  }
  return family.some((one) => moveOf(one).state === "standing") ? undefined : "done";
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
    (section === undefined || section === "ready" || section === "waiting" || section === "done")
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

const archivedAtOf = (node: AgentNode): number =>
  Math.max(...familyOf(node).map(({ archivedAt = 0 }) => archivedAt));

/** Whether nothing happened in a family for days. */
function isResting(node: AgentNode, section: SectionName, now: number): boolean {
  const family = familyOf(node);
  const last = Math.max(lastActive(node), ...family.map(({ seenAt = 0 }) => seenAt));
  return section === "done" && now - last > QUIET_MS;
}

/**
 * Every agent with those it started, in the section of whose move it is. Quiet standing jobs live in their own view
 * (`standingOf`) unless they need attention, are running, or have something unread.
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
      .toSorted((a, b) =>
        name === "archived"
          ? archivedAtOf(b) - archivedAtOf(a) || lastNews(b) - lastNews(a)
          : byNews
            ? lastNews(b) - lastNews(a)
            : lastAsked(b) - lastAsked(a),
      )
      .toSorted((a, b) =>
        name === "later" ? (dueOf(a) ?? Number.MAX_VALUE) - (dueOf(b) ?? Number.MAX_VALUE) : 0,
      );
    const resting = all.filter((node) => node.agent.id !== kept?.id && isResting(node, name, now));
    const nodes = all.filter((node) => !resting.includes(node));
    return all.length === 0 ? [] : [{ name, heading, nodes, resting }];
  });
}

/** Own active agents that run on a repeating schedule or watch a Worker, amiss ones first. */
export function standingOf(agents: ReadonlyArray<AgentRow>, now: number): Array<AgentNode> {
  return treeOf(
    agents.filter(({ archivedAt, access }) => archivedAt === undefined && access === undefined),
  )
    .filter((node) => hasStanding(familyOf(node)))
    .toSorted((a, b) => lastAsked(b) - lastAsked(a))
    .toSorted((a, b) => Number(isAmiss(b, now)) - Number(isAmiss(a, now)));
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
