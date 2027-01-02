import { signOf } from "../clients/pi-roam/shared/agent-groups.ts";
import type { AgentRow } from "../clients/pi-roam/shared/agent-row.ts";
import {
  currentHead,
  currentTrees,
  familyOf,
  lastActive,
  pinPlace,
  treeOf,
} from "../clients/pi-roam/shared/agent-tree.ts";
import type { AgentNode } from "../clients/pi-roam/shared/agent-tree.ts";
import { isBack, isPutOff, returnAt } from "../clients/pi-roam/shared/later.ts";
import { needsOwner } from "../clients/pi-roam/shared/needs-owner.ts";
import { awaitedBy } from "../clients/pi-roam/shared/awaited.ts";
import { isOwnWork } from "../clients/pi-roam/shared/schedule-label.ts";
import { moveOf } from "../clients/pi-roam/shared/whose-move.ts";

export const SECTIONS = [
  { name: "sent", heading: "Just sent" },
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
  readonly resting: ReadonlyArray<AgentNode>;
};

export type Kept = { readonly id: string; readonly section: SectionName };

type Sent = Pick<ReadonlyMap<string, unknown>, "has">;
const NOTHING_SENT: Sent = new Map<string, unknown>();

type Opened = Pick<ReadonlySet<string>, "has">;
const NOTHING_OPENED: Opened = new Set<string>();

// user-rule: 2026-12-26 — "maybe try 3 days"
const QUIET_MS = 3 * 24 * 3_600_000;

export const isInMiddle = (agent: AgentRow): boolean =>
  !isDecided(agent) &&
  (awaitedBy(agent).watches.length > 0 ||
    (agent.schedules ?? []).some((row) => isOwnWork(agent, row)));

const isDecided = (agent: AgentRow): boolean =>
  agent.status === "waiting_approval" && agent.needsYou === undefined;

export function isRowUnread(node: AgentNode, now: number): boolean {
  const sign = signOf(node);
  if (sign === "working" || sign === "retrying") {
    return false;
  }
  const { agent } = node;
  return agent.unread === true || (agent.later !== undefined && isBack(agent, familyOf(node), now));
}

export function isWorkBelow(node: AgentNode): boolean {
  const sign = signOf(node);
  return (sign === "working" || sign === "retrying") && node.agent.status !== "running";
}

export function isReady(node: AgentNode, now: number): boolean {
  return signOf(node) === "unread" || isBack(node.agent, familyOf(node), now);
}

function sectionOf(
  node: AgentNode,
  now: number,
  sent: Sent = NOTHING_SENT,
  opened: Opened = NOTHING_OPENED,
): SectionName | undefined {
  const { agent } = node;
  if (agent.archivedAt !== undefined) {
    return undefined;
  }
  if (agent.access !== undefined) {
    return "shared";
  }
  const family = familyOf(node);
  if (sent.has(agent.id)) {
    return "sent";
  }
  if (isPutOff(agent, family, now)) {
    return undefined;
  }
  if (family.some(({ pinned }) => pinned === true)) {
    return "pinned";
  }
  if (needsOwner(node, now)) {
    return "needsYou";
  }
  if (isReady(node, now)) {
    return "ready";
  }
  const sign = signOf(node);
  if (sign === "working" || sign === "retrying") {
    return "working";
  }
  if (family.some(isDecided)) {
    return "done";
  }
  if (family.some(isInMiddle)) {
    return "working";
  }
  if (opened.has(agent.id)) {
    return "ready";
  }
  return family.some((one) => ["standing", "waiting"].includes(moveOf(one).state))
    ? undefined
    : "done";
}

const archived = new WeakMap<ReadonlyArray<AgentRow>, ReadonlyArray<AgentNode>>();

function archivedTrees(agents: ReadonlyArray<AgentRow>): ReadonlyArray<AgentNode> {
  const known = archived.get(agents);
  if (known !== undefined) {
    return known;
  }
  const nodes = treeOf(agents.filter(({ archivedAt }) => archivedAt !== undefined));
  archived.set(agents, nodes);
  return nodes;
}

export const treesOf = (agents: ReadonlyArray<AgentRow>): ReadonlyArray<AgentNode> => [
  ...currentTrees(agents),
  ...archivedTrees(agents),
];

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
  const node = currentHead(agents, id);
  const section = node && sectionOf(node, now);
  return section === undefined ? undefined : { id, section };
}

export function aheadOf(
  agents: ReadonlyArray<AgentRow>,
  id: string,
  now: number,
): { readonly head: string; readonly isAhead: boolean } | undefined {
  const node =
    currentHead(agents, id) ??
    currentTrees(agents).find((tree) => familyOf(tree).some((agent) => agent.id === id));
  if (node === undefined) {
    return undefined;
  }
  const section = sectionOf(node, now);
  return {
    head: node.agent.id,
    isAhead: section === "needsYou" || section === "ready" || section === "working",
  };
}

export const lastNews = (node: AgentNode): number =>
  Math.max(lastActive(node), returnAt(node.agent, familyOf(node)) ?? 0);

const lastAsked = ({ agent }: AgentNode) => agent.askedAt ?? agent.createdAt;

const isAtRest = (node: AgentNode): boolean =>
  familyOf(node).every(({ status }) => status !== "running");

export const archivedAtOf = (node: AgentNode): number =>
  familyOf(node).reduce((at, agent) => Math.max(at, agent.archivedAt ?? 0), 0);

function isResting(node: AgentNode, now: number): boolean {
  const family = familyOf(node);
  const last = Math.max(lastActive(node), ...family.map(({ seenAt = 0 }) => seenAt));
  return now - last > QUIET_MS;
}

export function sectionsOf(
  agents: ReadonlyArray<AgentRow>,
  now: number,
  kept?: Kept,
  sent?: Sent,
  opened?: Opened,
): Array<Section> {
  const placed = currentTrees(agents).flatMap((node) => {
    const section = sectionOf(node, now, sent, opened);
    const isKept =
      kept !== undefined &&
      keepsSection(kept, node.agent.id, section) &&
      !isPutOff(node.agent, familyOf(node), now);
    const placedSection = isKept ? kept.section : section;
    return placedSection === undefined ? [] : [{ node, section: placedSection }];
  });
  return SECTIONS.flatMap(({ name, heading }) => {
    const byNews = name === "ready" || name === "done";
    const all = placed
      .filter(({ section }) => section === name)
      .map(({ node }) => node)
      .toSorted(
        (a, b) =>
          (name === "pinned" ? pinPlace(a) - pinPlace(b) || 0 : 0) ||
          (name === "working" ? Number(isAtRest(a)) - Number(isAtRest(b)) : 0) ||
          (byNews ? lastNews(b) - lastNews(a) : lastAsked(b) - lastAsked(a)),
      );
    const resting: Array<AgentNode> = [];
    const nodes: Array<AgentNode> = [];
    for (const node of all) {
      const quiet = name === "done" && node.agent.id !== kept?.id && isResting(node, now);
      (quiet ? resting : nodes).push(node);
    }
    return all.length === 0 ? [] : [{ name, heading, nodes, resting }];
  });
}

export type InProject = {
  readonly id: string | undefined;
  readonly name: string;
  readonly count: number;
};

export const inProject = (node: AgentNode, id: string | undefined): boolean =>
  node.agent.access === undefined && node.agent.project?.id === id;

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

export const archivedIn = (agents: ReadonlyArray<AgentRow>): Array<AgentNode> =>
  archivedTrees(agents).toSorted(
    (a, b) => archivedAtOf(b) - archivedAtOf(a) || lastNews(b) - lastNews(a),
  );
