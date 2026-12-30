import type { AgentRow } from "../clients/pi-roam/shared/agent-row.ts";
import { currentTrees, familyOf } from "../clients/pi-roam/shared/agent-tree.ts";
import { canWait } from "../clients/pi-roam/shared/later.ts";

/** The agents other than `id` that have something new for the person: those that wait for them first, then last active first. */
export function withNews(
  agents: ReadonlyArray<AgentRow>,
  id: string,
  now = Date.now(),
): Array<AgentRow> {
  return currentTrees(agents)
    .map((node) => ({ node, family: familyOf(node) }))
    .flatMap(({ node, family }) => (canWait(node.agent, family, now) ? [] : family))
    .filter((agent) => agent.id !== id && (agent.needsYou !== undefined || agent.unread === true))
    .toSorted(
      (a, b) =>
        Number(b.needsYou !== undefined) - Number(a.needsYou !== undefined) ||
        b.updatedAt - a.updatedAt,
    );
}
