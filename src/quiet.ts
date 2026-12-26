import { collectDescendants, isAgentBusy } from "./protocol.ts";
import type { AgentRecord } from "./protocol.ts";

// The owner's number: "auto archive after 7".
const ARCHIVE_AFTER_MS = 7 * 24 * 3_600_000;

type Resting = Pick<
  AgentRecord,
  | "id"
  | "parentId"
  | "status"
  | "pendingApprovals"
  | "updatedAt"
  | "seenAt"
  | "unread"
  | "pinned"
  | "watches"
  | "schedules"
  | "portals"
  | "landings"
>;

// agent-default (not a user rule): 2026-12-26 — a branch that is not as far as it can get keeps its agent in the list.
// agent-default (not a user rule): 2026-12-26 — so does an open portal, which its owner may still open.
function keeps({
  status,
  pendingApprovals,
  unread,
  pinned,
  watches = [],
  schedules = [],
  portals = [],
  landings = [],
}: Resting): boolean {
  return (
    isAgentBusy(status) ||
    pendingApprovals > 0 ||
    unread === true ||
    pinned === true ||
    watches.length + schedules.length + portals.length > 0 ||
    landings.some((landing) => !landing.over)
  );
}

/**
 * The agents to archive with those below them: each one that nobody among `agents` started, once it and all below it
 * are read, at rest, wait for nothing, and have neither done anything nor been looked at for seven days.
 */
export function quietFamilies(agents: ReadonlyArray<Resting>, now: number): Array<string> {
  const byId = new Map(agents.map((agent) => [agent.id, agent]));
  return agents.flatMap(({ id, parentId }) => {
    if (parentId !== undefined && parentId !== id && byId.has(parentId)) {
      return [];
    }
    const family = collectDescendants(agents, id).flatMap((member) => byId.get(member) ?? []);
    const last = Math.max(...family.map((agent) => Math.max(agent.updatedAt, agent.seenAt ?? 0)));
    return !family.some(keeps) && now - last > ARCHIVE_AFTER_MS ? [id] : [];
  });
}
