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
/**
 * Pure runtime-free protocol types and formatting helpers for unified message delivery,
 * parent/child orchestration, R2 file hand-offs, and fleet status.
 */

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

/** The id of the message that gives the agent `id` its first task. */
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
  /** Of a picture or a recording, in pixels. */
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
  /** The file it was made for, such as the map that a photo is on, and which is the one its owner was sent. */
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
  /** Answers to its open questions, which then make up the text. */
  answers?: Array<AskAnswer>;
  /** The outcome that offered this one-press reply. */
  suggestedFor?: number;
};

/** A model an agent can use (`GET /models`). */
export type ModelOption = {
  /** `provider/model`, as agents name it. */
  id: string;
  name: string;
  provider: string;
  /** The levels it takes; only `off` for one that does not reason. */
  thinking: Array<string>;
  speeds: Array<Speed>;
  contextWindow: number;
  /** Where its conversations are compacted, when that is well before the window is full. */
  compactsAt?: number | undefined;
};

export type Speed = "standard" | "fast" | "ultrafast";

/** What `POST /agents/:id/settings` changes, from the next model request on. */
export type AgentSettings = {
  model?: string;
  thinking?: ModelThinkingLevel | "persistent";
  speed?: Speed;
};

/** What the first message of a new agent brings besides its task. */
export type FirstMessage = Omit<AgentSettings, "model"> & {
  /** The incoming post, which may differ from the task that registered the agent if two posts raced. */
  message?: Required<Pick<MessageEnvelope, "id" | "author" | "text" | "steer">>;
  usesSandboxSettings?: boolean;
  files?: Array<FileRef>;
  /** Where the agent starts. */
  project?: Project;
  /** The size picked for its sandbox, or `auto` for what it needs, whatever its project picked. */
  sandboxSize?: SandboxSize;
};

export type AgentFleetReport = {
  /** All it has used so far; missing from an agent that still runs the release before this field. */
  models?: UsageByModel;
  /** What its providers read again so far, as their caches no longer had it. */
  misses?: MissesByModel;
  /** The Claude subscription's, from an agent that still runs the release before `plans`. */
  limits?: PlanLimits;
  /** What it heard of each subscription, by provider. */
  plans?: { [provider: string]: PlanLimits };
  status: AgentRunState;
  activity?: string;
  sandbox: boolean;
  pendingApprovals: number;
  usageInput: number;
  usageOutput: number;
  usageCost: number;
  /** When it last did something, whoever looked at it since. */
  updatedAt: number;
  /** The newest entry of its last run, once that ended. */
  saidThrough?: number;
  /** Whether its owner is the one to hear about that run. */
  owed?: boolean;
  needsAnswer?: boolean;
  /** It said nothing after this entry, so an owner who had seen that has seen all. */
  quietSince?: number;
  replies?: Array<string>;
  /** What it asks its owner and has no answer to yet. */
  asks?: Array<Ask>;
  /** What its conversation is about, and where each of it stands. */
  topics?: Topics;
  /** The steps of what it is doing. */
  plan?: Plan;
  retry?: ModelRetry;
};

/** The model failed to answer, and the run goes on by asking it again. */
export type ModelRetry = { at: number; why: string };

/** Why an agent waits for its owner. */
export type NeedsYou = "approval" | "question" | "failure";

export type AgentRecord = {
  id: string;
  owner: string;
  requester: string;
  parentId?: string;
  requestId?: string;
  /** `page` when a person started it in the page; left out when a token, another agent or the Worker did. */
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
  /** The addresses on GitHub whose news wakes it. */
  watches?: Array<string>;
  schedules?: Array<Schedule>;
  portals?: Array<PortalRow>;
  /** The GitHub repository it started in, `owner/name`. */
  repo?: string;
  /** The project its owner keeps it in. */
  project?: { id: string; name: string };
  /** Its last run ended after its owner last looked. */
  unread?: boolean;
  /** The newest entry of its last run, which `needsYou` and `replies` are about. */
  saidThrough?: number;
  needsYou?: NeedsYou;
  /** Answers its owner is likely to give, the likeliest first. */
  replies?: Array<string>;
  /** What it asks its owner and has no answer to yet. */
  asks?: Array<Ask>;
  /** What its conversation is about, and where each of it stands. */
  topics?: Topics;
  /** The steps of what it is doing. */
  plan?: Plan;
  retry?: ModelRetry;
  pinned?: boolean;
  /** Where its owner put it among the pinned ones: the lower, the higher up. */
  pinOrder?: number;
  /**
   * Its owner put it out of sight `at` this time, `until` that one or until it has something new. With `pin` it stays in
   * sight among the pinned ones instead, and asks for no attention until it has something new.
   */
  later?: { at: number; until?: number; pin?: boolean };
  /** When it last came to need its owner. */
  needsAt?: number;
  /** When it last said something its owner was to hear. */
  saidAt?: number;
  /** When its owner last had its newest answer on screen. */
  seenAt?: number;
  /** When a person last wrote to it; missing until they do after it started. */
  askedAt?: number;
  /** How far each branch it committed to has got; left out when it committed to none. */
  landings?: Array<Landing>;
  /** Left out when it is private. */
  sharing?: Sharing;
  /** What the reader may do with it, on another member's agent only. */
  access?: SharedAccess;
};

export type RepositoryOption = { repo: string; private: boolean };

/** A stored credential without its value (`GET /credentials`). */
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

/** What an agent reads of a message. One in a sandbox finds the attached files at their paths there. */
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
    // `withoutFileList` takes this block off again for display.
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

/** Also applies to replies saved before the bridge separated a generated user turn from a silence marker. */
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

/** `send_file`'s answer. Clients read the file from it, so old transcripts keep this form. */
export function formatSentFile(file: FileRef, toAgent?: string): string {
  const told = toAgent === undefined ? "" : ` (notified agent ${toAgent})`;
  const across =
    file.width === undefined || file.height === undefined ? "" : ` ${file.width}×${file.height} px`;
  return `Uploaded file "${file.name}" (${file.size} bytes, ${file.contentType}). fileId=${file.id}${across}${told}`;
}

/** Whether a file of `type` is a picture or a recording; undefined for anything else. */
const kind = (type: string) => /^(?:image|video)(?=\/)/.exec(type)?.[0];

/**
 * What `send_file` shows before a file of `contentType`, under `note`: the type of the file at `path`, or why the two
 * can't be shown as before and after.
 */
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

/** What `send_file` adds to its answer for a file it shows after `before`. Clients read both from it, so old transcripts keep this form. */
export function formatSentBefore(what: string, before: FileRef): string {
  return `Before it: ${formatSentFile(before)}\nShown before and after: ${what}`;
}

export type FleetTreeEntry = {
  agent: AgentRecord;
  depth: number;
};

type Kept = FleetTreeEntry & { finished: number };
export type ShortFleet = { shown: Array<Kept>; finished: number };

/** Whether an agent works, waits for its owner, or will be woken. */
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

/**
 * What `self` likely looks for in `tree`: itself, those above it, those it started, and any that are under way with
 * those above them. `finished` says how many went below each of them, and in all families that are left out whole.
 */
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

/**
 * Orders agents into a parent/child forest (newest roots first; children oldest-first under each parent).
 * Cycle-safe: any agent whose parent is absent or forms a cycle is promoted to a root.
 */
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

/**
 * Collects all descendants of `rootId` plus `rootId` itself, deepest children first (post-order), cycle-safe.
 */
export function collectDescendants(
  agents: ReadonlyArray<Pick<AgentRecord, "id" | "parentId">>,
  rootId: string,
): Array<string> {
  return familiesOf(agents)(rootId);
}

/** Index the parent links once for any number of post-order family walks. */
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

/** pi-durable's reasons for a run it gave up on after its host kept stopping under it. */
const HOST_STOPPED: ReadonlySet<string> = new Set(["interrupted", "restart_limit"]);

export function hostKeptStopping(reason: string): boolean {
  return HOST_STOPPED.has(reason);
}

/**
 * Names the likely cause of a run that ended because its host kept stopping. Cloudflare does not say why it stops an
 * object, and logs nothing in some cases; a deploy or a move stops it once, not on every try.
 */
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
