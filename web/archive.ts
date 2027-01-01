import type { AgentRow } from "../clients/pi-roam/shared/agent-row.ts";
import { currentHead, familyIn } from "../clients/pi-roam/shared/agent-tree.ts";
import { archiveEnds } from "../src/archive.ts";

export type ArchivePlan = {
  id: string;
  name: string;
  below: number;
  busy: boolean;
  canHide: boolean;
  ends: Array<string>;
};

export function archivePlan(
  agents: ReadonlyArray<AgentRow>,
  agent: AgentRow,
  working = false,
): ArchivePlan {
  const family = familyIn(agents, agent.id);
  return {
    id: agent.id,
    name: agent.name,
    below: family.length - 1,
    busy:
      working ||
      family.some(
        (row) =>
          row.status === "running" || row.status === "waiting_approval" || row.pendingApprovals > 0,
      ),
    canHide: currentHead(agents, agent.id) !== undefined,
    ends: archiveEnds(family),
  };
}

/** Computes archive plans for many targets in a single O(N) pass over `agents`. */
export function archivePlans(
  agents: ReadonlyArray<AgentRow>,
  targets: ReadonlyArray<AgentRow>,
): Array<ArchivePlan> {
  if (targets.length <= 1) {
    return targets.map((agent) => archivePlan(agents, agent));
  }
  const byId = new Map(agents.map((row) => [row.id, row]));
  const children = new Map<string, Array<AgentRow>>();
  for (const row of agents) {
    if (row.parentId !== undefined) {
      let list = children.get(row.parentId);
      if (list === undefined) {
        list = [];
        children.set(row.parentId, list);
      }
      list.push(row);
    }
  }
  return targets.map((agent) => {
    const family: Array<AgentRow> = [];
    const seen = new Set<string>([agent.id]);
    const stack: Array<AgentRow> = [agent];
    while (stack.length > 0) {
      const current = stack.pop();
      if (current === undefined) {
        continue;
      }
      family.push(current);
      for (const child of children.get(current.id) ?? []) {
        if (!seen.has(child.id)) {
          seen.add(child.id);
          stack.push(child);
        }
      }
    }
    const root = byId.get(agent.id);
    return {
      id: agent.id,
      name: agent.name,
      below: family.length - 1,
      busy: family.some(
        (row) =>
          row.status === "running" || row.status === "waiting_approval" || row.pendingApprovals > 0,
      ),
      canHide: root !== undefined && currentHead(agents, agent.id) !== undefined,
      ends: archiveEnds(family),
    };
  });
}

export function lossOf(ends: ReadonlyArray<string>): string {
  const kinds = ["schedule", "watch", "portal"];
  const words = kinds.flatMap((kind) => {
    const n = ends.filter((key) => key.startsWith(`${kind}:`)).length;
    if (!n) {
      return [];
    }
    return [n === 1 ? `a ${kind}` : `${n} ${kind}${kind === "watch" ? "es" : "s"}`];
  });
  return new Intl.ListFormat("en-GB").format(words);
}

export function stopLabel(below: number): string {
  if (below === 0) {
    return "Stop this agent";
  }
  return below === 1 ? "Stop it and its agent" : `Stop it and its ${below} agents`;
}
