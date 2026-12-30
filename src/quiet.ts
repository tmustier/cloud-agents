import { isPutOff } from "../clients/pi-roam/later.ts";
import { familiesOf, isAgentBusy } from "./protocol.ts";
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
  | "needsYou"
  | "pinned"
  | "later"
  | "askedAt"
  | "needsAt"
  | "saidAt"
  | "watches"
  | "schedules"
  | "landings"
>;

// agent-default (not a user rule): 2026-12-26 — a branch that is not as far as it can get keeps its agent in the list.
function keeps({
  status,
  pendingApprovals,
  unread,
  needsYou,
  pinned,
  watches = [],
  schedules = [],
  landings = [],
}: Resting): boolean {
  return (
    isAgentBusy(status) ||
    pendingApprovals > 0 ||
    unread === true ||
    needsYou === "question" ||
    pinned === true ||
    watches.length + schedules.length > 0 ||
    landings.some((landing) => !landing.over)
  );
}

/**
 * The agents to archive with those below them: each one that nobody among `agents` started, once it and all below it
 * are read, at rest, not put off, ask and wait for nothing, and have neither done anything nor been looked at for seven days.
 */
export function quietFamilies(agents: ReadonlyArray<Resting>, now: number): Array<string> {
  const descendants = familiesOf(agents);
  const byId = new Map(agents.map((agent) => [agent.id, agent]));
  return agents.flatMap(({ id, parentId }) => {
    if (parentId !== undefined && parentId !== id && byId.has(parentId)) {
      return [];
    }
    const family = descendants(id).flatMap((member) => byId.get(member) ?? []);
    const last = Math.max(
      ...family.flatMap(({ updatedAt, seenAt = 0, later }) => [
        updatedAt,
        seenAt,
        later?.until ?? 0,
      ]),
    );
    const root = byId.get(id);
    const isKept = family.some(keeps) || (root !== undefined && isPutOff(root, family, now));
    return !isKept && now - last > ARCHIVE_AFTER_MS ? [id] : [];
  });
}
