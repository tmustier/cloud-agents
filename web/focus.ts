import { signOf } from "../clients/pi-roam/agent-groups.ts";
import type { AgentRow } from "../clients/pi-roam/agent-row.ts";
import { familyOf } from "../clients/pi-roam/agent-tree.ts";
import type { AgentNode } from "../clients/pi-roam/agent-tree.ts";
import { missedIn, needsOwner } from "../clients/pi-roam/needs-owner.ts";
import type { ScheduleRow } from "../clients/pi-roam/schedule-label.ts";
import type { Approval } from "./api.ts";
import { callOf } from "./call-key.ts";
import type { Section } from "./sections.ts";

type What =
  | { kind: "approval"; approval: Approval }
  | { kind: "questions" }
  /** It said something that waits for an answer, without a question to press. */
  | { kind: "said" }
  | { kind: "failure" }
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
      return [{ key: `${agent.id} failure ${agent.needsAt ?? 0}`, kind: "failure" }];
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

/** All that its owner has to look at, one thing at a time: first what waits for them, then what came of the rest. */
export function focusOf(
  sections: ReadonlyArray<Section>,
  approvals: ReadonlyArray<Approval>,
  now: number,
): Array<Item> {
  const nodesIn = (name: Section["name"]) =>
    sections.filter((section) => section.name === name).flatMap(({ nodes }) => nodes);
  const pinned = nodesIn("pinned");
  const needs = [...pinned.filter((node) => needsOwner(node, now)), ...nodesIn("needsYou")];
  const ready = [...pinned.filter((node) => signOf(node) === "unread"), ...nodesIn("ready")];
  return [
    ...needs.flatMap((node) => needsIn(node, approvals, now)),
    ...ready.filter((node) => !needs.includes(node)).flatMap(resultsIn),
  ];
}
