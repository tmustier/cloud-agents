import type { AgentRow } from "../clients/pi-roam/shared/agent-row.ts";
import { familyOf } from "../clients/pi-roam/shared/agent-tree.ts";
import type { AgentNode } from "../clients/pi-roam/shared/agent-tree.ts";
import { isPinnedForLater } from "../clients/pi-roam/shared/later.ts";
import { missedIn, needsOwner } from "../clients/pi-roam/shared/needs-owner.ts";
import type { ScheduleRow } from "../clients/pi-roam/shared/schedule-label.ts";
import type { Approval } from "./api.ts";
import { callOf } from "./call-key.ts";
import { isReady } from "./sections.ts";
import type { Section } from "./sections.ts";
import { isStarting } from "./starting.ts";

type What =
  | { kind: "approval"; approval: Approval }
  | { kind: "questions" }
  /** It said something that waits for an answer, without a question to press. */
  | { kind: "said" }
  | { kind: "failure" }
  /** A new agent that was refused, and so has no thread yet. */
  | { kind: "unsent" }
  | { kind: "missed"; row: ScheduleRow }
  | { kind: "result" };

/** One thing for its owner to look at: from `agent`, in the family of `head`. */
export type Item = { key: string; head: AgentRow; agent: AgentRow } & What;

function asksOf(
  agent: AgentRow,
  approvals: ReadonlyArray<Approval>,
): Array<{ key: string } & What> {
  switch (agent.needsYou) {
    case undefined:
      return [];
    case "approval":
      return approvals.flatMap((approval) =>
        approval.agentId === agent.id
          ? [{ key: callOf(approval), kind: "approval" as const, approval }]
          : [],
      );
    case "failure":
      return [
        {
          key: `${agent.id} failure ${agent.needsAt ?? 0}`,
          kind: isStarting(agent.id) ? "unsent" : "failure",
        },
      ];
    case "question": {
      const asks = agent.asks ?? [];
      return asks.length === 0
        ? [{ key: `${agent.id} said ${agent.saidThrough ?? 0}`, kind: "said" }]
        : [
            {
              key: `${agent.id} asks ${asks.map(({ id }) => id).join(" ")}`,
              kind: "questions",
            },
          ];
    }
  }
}

function needsIn(
  node: AgentNode,
  approvals: ReadonlyArray<Approval>,
  now: number,
): ReadonlyArray<Item> {
  const head = node.agent;
  const asked = familyOf(node).flatMap((agent) =>
    asksOf(agent, approvals).map((what) => ({ ...what, head, agent })),
  );
  const missed = missedIn(node, now);
  return missed === undefined
    ? asked
    : [
        ...asked,
        {
          key: `${missed.agent.id} missed ${missed.schedule.id} ${missed.schedule.nextAt}`,
          kind: "missed",
          row: missed.schedule,
          head,
          agent: missed.agent,
        },
      ];
}

function resultsIn(node: AgentNode): ReadonlyArray<Item> {
  const unread = familyOf(node).filter((agent) => agent.unread === true);
  return (unread.length > 0 ? unread : [node.agent]).map((agent) => ({
    key: agent.unread
      ? `${agent.id} result ${agent.saidThrough ?? 0} read ${agent.seenAt ?? 0}`
      : `${agent.id} back ${agent.later?.until ?? 0}`,
    kind: "result",
    head: node.agent,
    agent,
  }));
}

/** Whether its thread says more about it than it does itself. */
export const hasBrief = ({ kind }: Item): boolean => kind !== "missed" && kind !== "unsent";

/** Since when there is this to look at. */
export function sinceOf({ kind, agent }: Item): number {
  switch (kind) {
    case "said":
    case "result":
      return agent.saidAt ?? agent.updatedAt;
    default:
      return agent.needsAt ?? agent.updatedAt;
  }
}

/** The card on screen, which stays with its agent when that has something else to show. */
export type Looked = Pick<Item, "key"> & { readonly agentId: string };

/** Drops keys that are no longer present in `active`, returning the same Set reference when unchanged. */
export function pruneKeys(
  keys: ReadonlySet<string>,
  active: ReadonlySet<string>,
): ReadonlySet<string> {
  if (keys.size === 0) {
    return keys;
  }
  let changed = false;
  for (const key of keys) {
    if (!active.has(key)) {
      changed = true;
      break;
    }
  }
  if (!changed) {
    return keys;
  }
  const next = new Set<string>();
  for (const key of keys) {
    if (active.has(key)) {
      next.add(key);
    }
  }
  return next;
}

/**
 * The card to show: `left` when it was taken back, or else the one looked at, or what its agent has instead of it, and
 * only without either the first that was not `passed`.
 */
export function cardOf(
  items: ReadonlyArray<Item>,
  looked: Looked | undefined,
  left: string | undefined,
  passed: ReadonlySet<string>,
): Item | undefined {
  const isNew = ({ key }: Item) => !passed.has(key);
  return (
    items.find(({ key }) => key === left) ??
    items.find(({ key }) => key === looked?.key) ??
    items.find((one) => one.agent.id === looked?.agentId && isNew(one)) ??
    items.find(isNew) ??
    items[0]
  );
}

/**
 * All that its owner has to look at, one thing at a time: first what waits for them, then what came of the rest. The
 * result with the key `looked` is on screen, and stays while its family goes on with something else.
 */
export function focusOf(
  sections: ReadonlyArray<Section>,
  approvals: ReadonlyArray<Approval>,
  now: number,
  looked?: string,
): Array<Item> {
  const nodesIn = (name: Section["name"]) =>
    sections.filter((section) => section.name === name).flatMap(({ nodes }) => nodes);
  const pinned = nodesIn("pinned").filter((node) => !isPinnedForLater(node.agent, familyOf(node)));
  const needs = [...pinned.filter((node) => needsOwner(node, now)), ...nodesIn("needsYou")];
  const ready = [...pinned.filter((node) => isReady(node, now)), ...nodesIn("ready")];
  const items = [
    ...needs.flatMap((node) => needsIn(node, approvals, now)),
    ...ready.filter((node) => !needs.includes(node)).flatMap(resultsIn),
  ];
  if (looked === undefined || items.some(({ key }) => key === looked)) {
    return items;
  }
  const onScreen = [...pinned, ...nodesIn("needsYou"), ...nodesIn("working")]
    .flatMap(resultsIn)
    .filter(
      ({ key, agent }) => key === looked && agent.unread === true && agent.needsYou === undefined,
    );
  return [...items, ...onScreen];
}
