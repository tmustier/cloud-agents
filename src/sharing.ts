import type { AgentRecord } from "./protocol.ts";

export const SHARINGS = ["private", "view", "prompt"] as const;

/** Who besides its owner reaches an agent: nobody, or the workspace's members to read it or to prompt it too. */
export type Sharing = (typeof SHARINGS)[number];

/** What a member may do with another member's agent. */
export type SharedAccess = Exclude<Sharing, "private">;

export type AgentAccess = "owner" | SharedAccess;

type Need = "read" | "prompt" | "own";

const READS: ReadonlySet<string | undefined> = new Set([
  undefined,
  "transcript",
  "stream",
  "usage",
  "changes",
  "entries",
  "wait",
]);
const PROMPTS: ReadonlySet<string | undefined> = new Set(["messages", "abort", "retry", "voice"]);
/** Listing an agent's files or opening voice starts containers, at its owner's cost, as a message does. */
const PROMPTING_READS: ReadonlySet<string | undefined> = new Set(["files", "voice"]);

export function parseSharing(value: unknown): Sharing | undefined {
  return SHARINGS.find((sharing) => sharing === value);
}

/** What `person` may do with `agent`; undefined when it is not theirs to see. */
export function accessTo(
  agent: { owner: string; sharing?: Sharing | undefined },
  person: string,
): AgentAccess | undefined {
  if (agent.owner === person) {
    return "owner";
  }
  return agent.sharing === "view" || agent.sharing === "prompt" ? agent.sharing : undefined;
}

/** What `METHOD /agents/:id/<action>` takes. Whatever is not named here stays with the owner. */
function needOf(method: string, action: string | undefined): Need {
  if (method === "GET" && READS.has(action)) {
    return "read";
  }
  const prompts = method === "POST" ? PROMPTS : method === "GET" ? PROMPTING_READS : undefined;
  return prompts?.has(action) === true ? "prompt" : "own";
}

/** Whether someone with `access` to an agent may call `METHOD /agents/:id/<action>`. */
export function mayCall(access: AgentAccess, method: string, action: string | undefined): boolean {
  const need = needOf(method, action);
  return access === "owner" || need === "read" || (need === "prompt" && access === "prompt");
}

/** `record` as a member who is not its owner gets it: without what is the owner's alone to see or to answer. */
export function forMember(record: AgentRecord, access: SharedAccess): AgentRecord {
  const {
    project: _project,
    unread: _unread,
    needsYou: _needsYou,
    replies: _replies,
    asks: _asks,
    pinned: _pinned,
    later: _later,
    needsAt: _needsAt,
    saidAt: _saidAt,
    seenAt: _seenAt,
    askedAt: _askedAt,
    portals: _portals,
    ...rest
  } = record;
  return { ...rest, pendingApprovals: 0, access };
}
