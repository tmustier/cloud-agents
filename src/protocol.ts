import type { SandboxSize } from "./sandbox-size";
import { FILE_LIST, SANDBOX_FILE_LIST } from "../clients/pi-roam/shared/file-list.ts";
import type { SandboxProvider } from "./sandbox-provider.ts";
import type { Ask, AskAnswer } from "./asks.ts";
import type { Plan } from "./plan.ts";
import type { Topics } from "./topics.ts";
import type { PortalRow } from "./portals";
import { attachmentPath } from "./attachments.ts";
import { contentTypeOf } from "./content-type.ts";
import type { Landing } from "./landing";
import type { Project } from "./project";
import type { ModelThinkingLevel } from "@earendil-works/pi-ai";
import type { PlanLimits } from "./plan-limits";
import type { Schedule } from "./schedule";
import type { MissesByModel } from "./cache-misses";
import type { UsageByModel } from "./usage";
import type { SharedAccess, Sharing } from "./sharing";

export const MESSAGE_SOURCES = [
  "user",
  "agent",
  "child_result",
  "approval",
  "schedule",
  "webhook",
  "watchdog",
  "check",
] as const;

export const taskMessageId = (id: string) => `task:${id}`;

export type MessageSource = (typeof MESSAGE_SOURCES)[number];

export type AgentRunState = "running" | "waiting_approval" | "idle" | "failed" | "stopped";

export type FileRef = {
  id: string;
  name: string;
  contentType: string;
  size: number;
  fromAgent?: string;
  note?: string;
  width?: number;
  height?: number;
};

export type FileRecord = {
  id: string;
  owner: string;
  requester: string;
  agentId: string;
  targetAgentId?: string;
  name: string;
  contentType: string;
  size: number;
  r2Key: string;
  note?: string;
  partOf?: string;
  createdAt: number;
};

export type SlackThreadTarget = {
  channel: string;
  threadTs: string;
};

export type ReplyTarget = {
  agentId?: string;
  taskId?: string;
  signalKey?: string;
  slack?: SlackThreadTarget;
};

export type MessageEnvelope = {
  id?: string;
  owner: string;
  requester: string;
  author: string;
  source: MessageSource;
  text: string;
  steer?: boolean;
  keepOnAbort?: boolean;
  replyTo?: ReplyTarget;
  files?: Array<FileRef>;
  answers?: Array<AskAnswer>;
  suggestedFor?: number;
};

export type ModelOption = {
  id: string;
  name: string;
  provider: string;
  thinking: Array<string>;
  speeds: Array<Speed>;
  contextWindow: number;
  compactsAt?: number | undefined;
};

export type Speed = "standard" | "fast" | "ultrafast";

export type AgentSettings = {
  model?: string;
  thinking?: ModelThinkingLevel | "persistent";
  speed?: Speed;
};

export type FirstMessage = Omit<AgentSettings, "model"> & {
  message?: Required<Pick<MessageEnvelope, "id" | "author" | "text" | "steer">>;
  usesSandboxSettings?: boolean;
  files?: Array<FileRef>;
  project?: Project;
  sandboxSize?: SandboxSize;
};

export type AgentFleetReport = {
  models?: UsageByModel;
  misses?: MissesByModel;
  limits?: PlanLimits;
  plans?: { [provider: string]: PlanLimits };
  status: AgentRunState;
  activity?: string;
  sandbox: boolean;
  pendingApprovals: number;
  usageInput: number;
  usageOutput: number;
  usageCost: number;
  updatedAt: number;
  saidThrough?: number;
  owed?: boolean;
  needsAnswer?: boolean;
  quietSince?: number;
  replies?: Array<string>;
  asks?: Array<Ask>;
  topics?: Topics;
  plan?: Plan;
  retry?: ModelRetry;
};

export type ModelRetry = { at: number; why: string };

export type NeedsYou = "approval" | "question" | "failure";

export type AgentRecord = {
  id: string;
  owner: string;
  requester: string;
  parentId?: string;
  requestId?: string;
  startedIn?: "page";
  name: string;
  task: string;
  model: string;
  target?: string;
  sandboxProvider?: SandboxProvider;
  sandboxTrial?: SandboxProvider;
  sandboxEgress?: "proxy";
  cwd?: string;
  allowedDomains?: Array<string>;
  createdAt: number;
  status: AgentRunState;
  activity?: string;
  sandbox: boolean;
  pendingApprovals: number;
  usageInput: number;
  usageOutput: number;
  usageCost: number;
  updatedAt: number;
  archivedAt?: number;
  watches?: Array<string>;
  schedules?: Array<Schedule>;
  portals?: Array<PortalRow>;
  repo?: string;
  project?: { id: string; name: string };
  unread?: boolean;
  saidThrough?: number;
  needsYou?: NeedsYou;
  replies?: Array<string>;
  asks?: Array<Ask>;
  topics?: Topics;
  plan?: Plan;
  retry?: ModelRetry;
  pinned?: boolean;
  pinOrder?: number;
  later?: { at: number; until?: number; pin?: boolean };
  needsAt?: number;
  saidAt?: number;
  seenAt?: number;
  askedAt?: number;
  landings?: Array<Landing>;
  sharing?: Sharing;
  access?: SharedAccess;
};

export type RepositoryOption = { repo: string; private: boolean };

export type CredentialSummary = {
  provider: string;
  type: "api_key" | "oauth";
  expires?: number;
  updatedAt: number;
};

export type ChildResultPayload = {
  childId: string;
  childName: string;
  operationId: string;
  status: "done" | "unanswered";
  text?: string;
  reason?: string;
};

export function isMessageSource(value: unknown): value is MessageSource {
  return typeof value === "string" && (MESSAGE_SOURCES as ReadonlyArray<string>).includes(value);
}

export function deriveChildRequestId(parentId: string, callId: string): string {
  return `start:${parentId}:${callId}`;
}

export function deriveSendOperationId(senderId: string, callId: string): string {
  return `msg:${senderId}:${callId}`;
}

export function deriveChildResultOperationId(childId: string, operationId: string): string {
  return `result:${childId}:${operationId}`;
}

export function isAgentBusy(status: AgentRunState): boolean {
  return status === "running" || status === "waiting_approval";
}

export function deriveAgentRunState(input: {
  busy: boolean;
  waitingApproval: boolean;
  failed: boolean;
  stopped: boolean;
}): AgentRunState {
  if (input.waitingApproval) {
    return "waiting_approval";
  }
  if (input.busy) {
    return "running";
  }
  if (input.stopped) {
    return "stopped";
  }
  if (input.failed) {
    return "failed";
  }
  return "idle";
}

export { withoutFileList } from "../clients/pi-roam/shared/file-list.ts";

function peerText(text: string): string {
  return text.replaceAll(
    /^[^\S\r\n\u2028\u2029]*(?=\[source=|Child agent ".*" \([\w-]+\) (?:finished operations? |ended unanswered ))/gm,
    "> ",
  );
}

const oneLine = (name: string): string => name.replaceAll(/[\r\n\u2028\u2029]/g, " ");

export function formatDeliveredMessage(
  envelope: MessageEnvelope,
  machine: "sandbox" | "other" = "other",
): string {
  const parts: Array<string> = [];
  if (
    envelope.source !== "user" ||
    envelope.requester !== envelope.owner ||
    /^\s*(?:\[source=|Child agent ")/.test(envelope.text)
  ) {
    parts.push(
      `[source=${envelope.source} author=${oneLine(envelope.author)} requester=${oneLine(envelope.requester)}]`,
    );
  }
  parts.push(envelope.source === "agent" ? peerText(envelope.text) : envelope.text);
  if (envelope.files !== undefined && envelope.files.length > 0) {
    const fileLines = envelope.files.map((file) => {
      const note = file.note ? ` — ${file.note}` : "";
      const about = oneLine(`(${file.contentType}, ${file.size} bytes)${note}`);
      return machine === "sandbox"
        ? `- ${attachmentPath(file)} ${about}`
        : `- fileId=${file.id} name=${oneLine(file.name)} ${about}`;
    });
    parts.push(`${machine === "sandbox" ? SANDBOX_FILE_LIST : FILE_LIST}\n${fileLines.join("\n")}`);
  }
  return parts.join("\n\n");
}

export function childAnswer(result: ChildResultPayload): ChildResultPayload {
  return result.status === "done" &&
    /^\s*NO_REPLY\s+user\s+<USER_REQUEST>\s*\[source=/.test(result.text ?? "")
    ? { ...result, text: "NO_REPLY" }
    : result;
}

export function formatChildResultMessage(
  result: ChildResultPayload,
  ids: ReadonlyArray<string> = [result.operationId],
  placed = false,
): string {
  if (result.status === "done") {
    const body = peerText(childAnswer(result).text?.trim() || "(no text answer)");
    return `Child agent "${oneLine(result.childName)}" (${result.childId}) finished operation${ids.length > 1 ? "s" : ""} ${ids.join(", ")}:\n\n${body}`;
  }
  const reason = result.reason ?? "unknown";
  const delivery = placed
    ? ` The ${ids.length > 1 ? "messages were" : "message was"} delivered but got no answer.`
    : "";
  return `Child agent "${oneLine(result.childName)}" (${result.childId}) ended unanswered (${reason}) on operation ${ids.length > 1 ? "IDs " : ""}${ids.join(", ")}.${delivery} Use agent_transcript for details.`;
}

// Clients read the file from this answer, and old transcripts keep this form.
export function formatSentFile(file: FileRef, toAgent?: string): string {
  const told = toAgent === undefined ? "" : ` (notified agent ${toAgent})`;
  const across =
    file.width === undefined || file.height === undefined ? "" : ` ${file.width}×${file.height} px`;
  return `Uploaded file "${file.name}" (${file.size} bytes, ${file.contentType}). fileId=${file.id}${across}${told}`;
}

const kind = (type: string) => /^(?:image|video)(?=\/)/.exec(type)?.[0];

export function parseBefore(
  path: string,
  note: string | undefined,
  contentType: string,
): { what: string; contentType: string } | { error: string } {
  const what = (note ?? "").replaceAll(/\s+/g, " ").trim();
  if (what === "") {
    return { error: "Say in `note` what the two show." };
  }
  const before = contentTypeOf(path) ?? "";
  if (kind(before) === undefined || kind(contentType) === undefined) {
    return {
      error:
        "Before and after are each a picture (png, jpg, webp, gif) or a recording (mp4, webm).",
    };
  }
  if (kind(before) !== kind(contentType)) {
    return { error: "Show two pictures or two recordings, not one of each." };
  }
  return { what, contentType: before };
}

// Clients read both files from this answer, and old transcripts keep this form.
export function formatSentBefore(what: string, before: FileRef): string {
  return `Before it: ${formatSentFile(before)}\nShown before and after: ${what}`;
}

export type FleetTreeEntry = {
  agent: AgentRecord;
  depth: number;
};

type Kept = FleetTreeEntry & { finished: number };
export type ShortFleet = { shown: Array<Kept>; finished: number };

function isUnderWay(
  agent: Pick<AgentRecord, "status" | "pendingApprovals" | "needsYou" | "watches" | "schedules">,
): boolean {
  return (
    isAgentBusy(agent.status) ||
    agent.pendingApprovals > 0 ||
    agent.needsYou !== undefined ||
    (agent.watches ?? []).length + (agent.schedules ?? []).length > 0
  );
}

export function withoutFinished(tree: ReadonlyArray<FleetTreeEntry>, self: string): ShortFleet {
  const shown: Array<Kept> = [];
  const kept = new Set<string>();
  const counts = new Map<string, number>();
  let whole = 0;
  for (const { agent, depth } of tree.toReversed()) {
    const { id, parentId } = agent;
    const finished = counts.get(id) ?? 0;
    const above = depth === 0 ? undefined : parentId;
    if (above === self || id === self || isUnderWay(agent) || kept.has(id)) {
      shown.push({ agent, depth, finished });
      if (above !== undefined) {
        kept.add(above);
      }
    } else if (above === undefined) {
      whole += finished + 1;
    } else {
      counts.set(above, (counts.get(above) ?? 0) + finished + 1);
    }
  }
  return { shown: shown.reverse(), finished: whole };
}

export function formatFleetTree(agents: ReadonlyArray<AgentRecord>): Array<FleetTreeEntry> {
  const byId = new Map(agents.map((a) => [a.id, a]));
  const childrenByParent = new Map<string, Array<AgentRecord>>();
  const roots: Array<AgentRecord> = [];
  for (const agent of agents) {
    if (agent.parentId !== undefined && agent.parentId !== agent.id && byId.has(agent.parentId)) {
      const list = childrenByParent.get(agent.parentId) ?? [];
      list.push(agent);
      childrenByParent.set(agent.parentId, list);
    } else {
      roots.push(agent);
    }
  }
  roots.sort((a, b) => b.createdAt - a.createdAt);
  for (const list of childrenByParent.values()) {
    list.sort((a, b) => a.createdAt - b.createdAt);
  }
  const out: Array<FleetTreeEntry> = [];
  const visited = new Set<string>();
  const visit = (agent: AgentRecord, depth: number): void => {
    if (visited.has(agent.id)) {
      return;
    }
    visited.add(agent.id);
    out.push({ agent, depth });
    for (const child of childrenByParent.get(agent.id) ?? []) {
      visit(child, depth + 1);
    }
  };
  for (const root of roots) {
    visit(root, 0);
  }
  for (const agent of agents) {
    if (!visited.has(agent.id)) {
      visit(agent, 0);
    }
  }
  return out;
}

export function collectDescendants(
  agents: ReadonlyArray<Pick<AgentRecord, "id" | "parentId">>,
  rootId: string,
): Array<string> {
  return familiesOf(agents)(rootId);
}

export function familiesOf(agents: ReadonlyArray<Pick<AgentRecord, "id" | "parentId">>) {
  const childrenByParent = new Map<string, Array<string>>();
  for (const agent of agents) {
    if (agent.parentId !== undefined && agent.parentId !== agent.id) {
      const list = childrenByParent.get(agent.parentId) ?? [];
      list.push(agent.id);
      childrenByParent.set(agent.parentId, list);
    }
  }
  return (rootId: string) => {
    const visited = new Set<string>();
    const order: Array<string> = [];
    const walk = (id: string): void => {
      if (visited.has(id)) {
        return;
      }
      visited.add(id);
      for (const childId of childrenByParent.get(id) ?? []) {
        walk(childId);
      }
      order.push(id);
    };
    walk(rootId);
    return order;
  };
}

export type RunFailure = { reason: string; detail?: string };

const OUT_OF_MEMORY =
  "probably out of memory; the agent was shut down on every try, and going over its 128 MB limit is the usual cause";

// pi-durable's reasons for ending a run after its host stopped it on every try.
const HOST_STOPPED: ReadonlySet<string> = new Set(["interrupted", "restart_limit"]);

export function hostKeptStopping(reason: string): boolean {
  return HOST_STOPPED.has(reason);
}

// Cloudflare doesn't report why it stops an object, and logs nothing in some cases; a deploy or a move stops it once,
// not on every try.
export function explainReason(reason: string): string {
  return hostKeptStopping(reason) ? `${reason}: ${OUT_OF_MEMORY}` : reason;
}

export function explainRunFailure(failure: RunFailure): RunFailure {
  const { reason, detail } = failure;
  if (hostKeptStopping(reason)) {
    const cause = `${OUT_OF_MEMORY.charAt(0).toUpperCase()}${OUT_OF_MEMORY.slice(1)}.`;
    return { reason, detail: detail === undefined ? cause : `${cause} ${detail}` };
  }
  return detail === undefined ? { reason } : { reason, detail };
}
