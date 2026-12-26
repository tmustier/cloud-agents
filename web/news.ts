import type { AgentRow } from "../clients/pi-roam/agent-row.ts";

/** The agents other than `id` that have something new for the person: those that wait for them first, then last active first. */
export function withNews(agents: ReadonlyArray<AgentRow>, id: string): Array<AgentRow> {
  return agents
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
