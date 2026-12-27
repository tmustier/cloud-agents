import type { AgentRow } from "../clients/pi-roam/agent-row.ts";
import { familyOf, treeOf } from "../clients/pi-roam/agent-tree.ts";
import { isPutOff } from "../clients/pi-roam/later.ts";

/** The agents other than `id` that have something new for the person: those that wait for them first, then last active first. */
export function withNews(
  agents: ReadonlyArray<AgentRow>,
  id: string,
  now = Date.now(),
): Array<AgentRow> {
  return treeOf(agents)
    .map((node) => ({ node, family: familyOf(node) }))
    .flatMap(({ node, family }) => (isPutOff(node.agent, family, now) ? [] : family))
    .filter(
      (agent) =>
        agent.id !== id &&
        agent.archivedAt === undefined &&
        (agent.needsYou !== undefined || agent.unread === true),
    )
    .toSorted(
      (a, b) =>
        Number(b.needsYou !== undefined) - Number(a.needsYou !== undefined) ||
        b.updatedAt - a.updatedAt,
    );
}
