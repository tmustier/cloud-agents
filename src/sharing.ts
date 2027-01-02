import type { AgentRecord } from "./protocol.ts";

export const SHARINGS = ["private", "view", "prompt"] as const;

export type Sharing = (typeof SHARINGS)[number];

export type SharedAccess = Exclude<Sharing, "private">;

export type AgentAccess = "owner" | SharedAccess;

type Need = "read" | "prompt" | "own";

const READS: ReadonlySet<string | undefined> = new Set([
  undefined,
  "transcript",
  "stream",
  "snapshot",
  "usage",
  "changes",
  "entries",
  "wait",
]);
const PROMPTS: ReadonlySet<string | undefined> = new Set(["messages", "abort", "retry", "voice"]);
const PROMPTING_READS: ReadonlySet<string | undefined> = new Set(["files", "voice"]);

export function parseSharing(value: unknown): Sharing | undefined {
  return SHARINGS.find((sharing) => sharing === value);
}

export function accessTo(
  agent: { owner: string; sharing?: Sharing | undefined },
  person: string,
): AgentAccess | undefined {
  if (agent.owner === person) {
    return "owner";
  }
  return agent.sharing === "view" || agent.sharing === "prompt" ? agent.sharing : undefined;
}

function needOf(method: string, action: string | undefined): Need {
  if (method === "GET" && READS.has(action)) {
    return "read";
  }
  const prompts = method === "POST" ? PROMPTS : method === "GET" ? PROMPTING_READS : undefined;
  return prompts?.has(action) === true ? "prompt" : "own";
}

export function mayCall(access: AgentAccess, method: string, action: string | undefined): boolean {
  const need = needOf(method, action);
  return access === "owner" || need === "read" || (need === "prompt" && access === "prompt");
}

export function attentionFor(
  { pendingApprovals, needsYou }: Pick<AgentRecord, "pendingApprovals" | "needsYou">,
  access: AgentAccess,
) {
  return access === "owner" ? { pendingApprovals, needsYou } : { pendingApprovals: 0 };
}

export function forMember(record: AgentRecord, access: SharedAccess): AgentRecord {
  const {
    project: _project,
    unread: _unread,
    needsYou: _needsYou,
    replies: _replies,
    asks: _asks,
    pinned: _pinned,
    pinOrder: _pinOrder,
    later: _later,
    needsAt: _needsAt,
    saidAt: _saidAt,
    seenAt: _seenAt,
    askedAt: _askedAt,
    portals: _portals,
    ...rest
  } = record;
  return { ...rest, ...attentionFor(record, access), access };
}
