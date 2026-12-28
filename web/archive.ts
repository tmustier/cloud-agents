import type { AgentRow } from "../clients/pi-roam/agent-row.ts";
import { collectDescendants } from "../src/protocol.ts";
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
  const ids = new Set(collectDescendants(agents, agent.id));
  const family = agents.filter((row) => ids.has(row.id));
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
    canHide: !agents.some((row) => row.id === agent.parentId && row.id !== agent.id),
    ends: archiveEnds(family),
  };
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
