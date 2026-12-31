import { defineExtension, defineSignal, hook, ToolTask } from "@earendil-works/pi-durable";
import type { EntryRecord, HookApi, JsonObject, TaskId } from "@earendil-works/pi-durable";
import { bool, obj, opt, str } from "@earendil-works/pi-schema";
import { askView } from "./ask-view.ts";
import type { AskView } from "./ask-view.ts";
import { withReasonSaid } from "./call-reason.ts";
import { mailChanges } from "./mail-edit.ts";
import type { MailEdit } from "./mail-edit.ts";
import { formatError, isJsonObject, parseJsonObject } from "./parse";

/** The owner’s decision for one version of a gated tool call. */
export const Approval = defineSignal({
  name: "approvals.decision",
  version: 1,
  schema: obj({ allow: bool(), reason: opt(str()), wrote: opt(bool()) }),
});

// agent-default (not a user rule): 2026-12-09 — how long a gated call waits before expiring.
export const WAIT_MS = 24 * 60 * 60 * 1000;

export const UNANSWERED = "Your owner did not approve this within a day, so it was not run.";

export const refusal = ({ reason, wrote }: Partial<ApprovalDecision>): string =>
  wrote === true
    ? "Your owner wrote to you instead of deciding on this, so it was not run, and its card is gone. Their message follows. Calling it again, as it was or changed, shows them a new card."
    : reason
      ? `Your owner did not approve this, so it was not run. They said: ${reason}`
      : "Your owner refused this, so it was not run.";

export type ApprovalDecision = {
  allow: boolean;
  reason?: string;
  /** They sent the agent a message instead, which put the call aside. */
  wrote?: boolean;
  /** What they changed in the email on its card. */
  edit?: MailEdit;
  at: number;
};

export type ApprovalPrompt = { author: string; entry: number };

export type ApprovalOutcome = {
  prompts?: Array<ApprovalPrompt>;
  tool: string;
  owner: string;
  outcome: "approved" | "edited" | "refused" | "overtaken" | "expired" | "withdrawn";
  at: number;
};

/** The first placed message per writer. The ordinary single-owner turn needs no label. */
export function approvalPrompts(
  owner: string,
  entries: ReadonlyArray<Pick<EntryRecord, "kind" | "data"> & { id: number }>,
): Array<ApprovalPrompt> | undefined {
  const writers = new Map<string, number>();
  for (const { kind, data, id } of entries) {
    if (kind !== "cloud.message" || !isJsonObject(data) || data["source"] !== "user") {
      continue;
    }
    const author = data["author"];
    if (typeof author === "string" && author && !writers.has(author)) {
      writers.set(author, id);
    }
  }
  if (writers.size === 0 || (writers.size === 1 && writers.has(owner))) {
    return undefined;
  }
  return Array.from(writers, ([author, entry]) => ({ author, entry }));
}

/** Pi appends a result for the model's tool, not for any calls nested inside it. */
export function resultTask(
  task: number,
  nested: ReadonlyArray<{ taskId: number; parentTaskId: number }> = [],
): string {
  let outer = task;
  for (const slot of nested.toReversed()) {
    if (slot.taskId === outer) {
      outer = slot.parentTaskId;
    }
  }
  return String(outer);
}

export type ApprovalAsk = {
  prompts?: Array<ApprovalPrompt>;
  resultTaskId?: string;
  owner: string;
  requester: string;
  taskId: string;
  key: string;
  tool: string;
  argumentsJson: string;
  /** The saved draft the arguments name, as its service last returned it, and what the service itself asks. */
  draftJson?: string;
  until: number;
};

/** Signals Pi accepted but Control may not yet know about. Pi drops its signal memos on task completion. */
export function approvalReceipts(kv: SyncKvStorage) {
  const prefix = "approvalReceipt:";
  const name = (taskId: string, key: string) => `${prefix}${taskId}:${key}`;
  return {
    remember: (taskId: string, key: string) => kv.put(name(taskId, key), { taskId, key }),
    has: (taskId: string, key: string) => kv.get(name(taskId, key)) !== undefined,
    forget: (taskId: string, key: string) => kv.delete(name(taskId, key)),
    pending: () =>
      Array.from(
        kv.list<Pick<ApprovalAsk, "taskId" | "key">>({ prefix }),
        ([, receipt]) => receipt,
      ),
  };
}

/** What an approval shows of the call that waits for it. */
export const viewOf = ({
  tool,
  argumentsJson,
  draftJson,
}: Pick<ApprovalAsk, "tool" | "argumentsJson" | "draftJson">): AskView =>
  askView(
    tool,
    parseJsonObject(argumentsJson),
    draftJson === undefined ? undefined : parseJsonObject(draftJson),
  );

export type ApprovalRecord = ApprovalAsk & {
  agentId: string;
  createdAt: number;
  decision?: ApprovalDecision;
  deliveredAt?: number;
  withdrawnAt?: number;
};

export type ApprovalDecisionKind = "allow" | "refuse" | "overtaken";

export function decisionKindOf(decision: ApprovalDecision): ApprovalDecisionKind {
  if (decision.allow) {
    return "allow";
  }
  return decision.wrote === true ? "overtaken" : "refuse";
}

export function decisionOutcomeOf({
  allow,
  wrote,
  edit,
}: ApprovalDecision): "approved" | "edited" | "refused" | "overtaken" {
  if (allow) {
    return edit === undefined ? "approved" : "edited";
  }
  return wrote === true ? "overtaken" : "refused";
}

/** Explicit approval record phase matching `specs/ApprovalLifecycle.tla`. */
export type ApprovalPhase =
  | { readonly kind: "pending"; readonly until: number }
  | { readonly kind: "decided"; readonly decision: ApprovalDecision; readonly until: number }
  | {
      readonly kind: "delivered";
      readonly decision: ApprovalDecision;
      readonly deliveredAt: number;
    }
  | {
      readonly kind: "withdrawn";
      readonly withdrawnAt: number;
      readonly decision?: ApprovalDecision;
    }
  | {
      readonly kind: "expired";
      readonly until: number;
      readonly decision?: ApprovalDecision;
    };

export type ApprovalPhaseInput = Pick<
  ApprovalRecord,
  "decision" | "deliveredAt" | "withdrawnAt" | "until"
>;

/** Projects a persisted approval row into its mutually exclusive `ApprovalPhase`. */
export function approvalPhaseOf(record: ApprovalPhaseInput, now: number): ApprovalPhase {
  if (record.deliveredAt !== undefined && record.decision !== undefined) {
    return {
      kind: "delivered",
      decision: record.decision,
      deliveredAt: record.deliveredAt,
    };
  }
  if (record.withdrawnAt !== undefined) {
    return {
      kind: "withdrawn",
      withdrawnAt: record.withdrawnAt,
      ...(record.decision !== undefined && { decision: record.decision }),
    };
  }
  if (record.until <= now) {
    return {
      kind: "expired",
      until: record.until,
      ...(record.decision !== undefined && { decision: record.decision }),
    };
  }
  if (record.decision !== undefined) {
    return {
      kind: "decided",
      decision: record.decision,
      until: record.until,
    };
  }
  return { kind: "pending", until: record.until };
}

export type ApprovalEvent =
  | { readonly kind: "decide"; readonly decision: ApprovalDecision; readonly now: number }
  | { readonly kind: "overtake"; readonly at: number }
  | { readonly kind: "deliver"; readonly at: number }
  | { readonly kind: "withdrawOpen"; readonly at: number }
  | { readonly kind: "closeUndelivered"; readonly at: number }
  | { readonly kind: "expire"; readonly now: number };

export type ApprovalTransitionResult =
  | { readonly ok: true; readonly phase: ApprovalPhase; readonly changed: boolean }
  | { readonly ok: false; readonly reason: string };

function sameEdit(one: MailEdit | undefined, other: MailEdit | undefined): boolean {
  return JSON.stringify(one ?? null) === JSON.stringify(other ?? null);
}

/** Pure transition function for `ApprovalPhase` matching `specs/ApprovalLifecycle.tla`. */
export function transitionApproval(
  phase: ApprovalPhase,
  event: ApprovalEvent,
): ApprovalTransitionResult {
  switch (event.kind) {
    case "decide": {
      if (phase.kind === "pending") {
        if (event.now >= phase.until) {
          return { ok: false, reason: "This approval has expired." };
        }
        return {
          ok: true,
          phase: { kind: "decided", decision: event.decision, until: phase.until },
          changed: true,
        };
      }
      if (phase.kind === "decided") {
        if (event.now >= phase.until) {
          return { ok: false, reason: "This approval has expired." };
        }
        if (phase.decision.allow !== event.decision.allow) {
          return {
            ok: false,
            reason: `This call was already ${phase.decision.allow ? "approved" : "refused"}`,
          };
        }
        if (!sameEdit(phase.decision.edit, event.decision.edit)) {
          return {
            ok: false,
            reason:
              phase.decision.edit !== undefined
                ? "This call was already approved with different edits."
                : "This call was already approved without edits.",
          };
        }
        return { ok: true, phase, changed: false };
      }
      return {
        ok: false,
        reason: "No pending approval for this call. It was already decided, stopped or expired.",
      };
    }

    case "overtake": {
      if (phase.kind === "pending") {
        if (event.at >= phase.until) {
          return { ok: true, phase, changed: false };
        }
        return {
          ok: true,
          phase: {
            kind: "decided",
            decision: { allow: false, wrote: true, at: event.at },
            until: phase.until,
          },
          changed: true,
        };
      }
      if (phase.kind === "decided" && phase.decision.wrote === true && event.at < phase.until) {
        return { ok: true, phase, changed: false };
      }
      return { ok: true, phase, changed: false };
    }

    case "deliver": {
      if (phase.kind === "delivered") {
        return { ok: true, phase, changed: false };
      }
      if (phase.kind === "decided") {
        return {
          ok: true,
          phase: { kind: "delivered", decision: phase.decision, deliveredAt: event.at },
          changed: true,
        };
      }
      if (phase.kind === "expired" && phase.decision !== undefined) {
        return {
          ok: true,
          phase: { kind: "delivered", decision: phase.decision, deliveredAt: event.at },
          changed: true,
        };
      }
      return {
        ok: false,
        reason:
          phase.kind === "withdrawn"
            ? "Cannot mark a withdrawn approval as delivered."
            : "Cannot mark an undecided approval as delivered.",
      };
    }

    case "withdrawOpen": {
      if (phase.kind !== "pending" || event.at >= phase.until) {
        return { ok: true, phase, changed: false };
      }
      return {
        ok: true,
        phase: { kind: "withdrawn", withdrawnAt: event.at },
        changed: true,
      };
    }

    case "closeUndelivered": {
      if (phase.kind === "delivered" || phase.kind === "withdrawn") {
        return { ok: true, phase, changed: false };
      }
      return {
        ok: true,
        phase: {
          kind: "withdrawn",
          withdrawnAt: event.at,
          ...(phase.kind !== "pending" &&
            phase.decision !== undefined && { decision: phase.decision }),
        },
        changed: true,
      };
    }

    case "expire": {
      if (phase.kind === "pending" && event.now >= phase.until) {
        return { ok: true, phase: { kind: "expired", until: phase.until }, changed: true };
      }
      if (phase.kind === "decided" && event.now >= phase.until) {
        return {
          ok: true,
          phase: { kind: "expired", until: phase.until, decision: phase.decision },
          changed: true,
        };
      }
      return { ok: true, phase, changed: false };
    }
  }
}

/** Public outcome projection of an `ApprovalPhase` for tool results; undefined while still pending. */
export function approvalOutcomeOf(
  phase: ApprovalPhase,
): { readonly outcome: ApprovalOutcome["outcome"]; readonly at: number } | undefined {
  switch (phase.kind) {
    case "pending":
      return undefined;
    case "withdrawn":
      return { outcome: "withdrawn", at: phase.withdrawnAt };
    case "decided":
    case "delivered":
      return { outcome: decisionOutcomeOf(phase.decision), at: phase.decision.at };
    case "expired":
      return phase.decision !== undefined
        ? { outcome: decisionOutcomeOf(phase.decision), at: phase.decision.at }
        : { outcome: "expired", at: phase.until };
  }
}

type Preview = (tool: string, args: JsonObject) => Promise<JsonObject | undefined>;

/** The same first card on each wake, even if the draft has since changed. */
export async function approvalVersion(
  api: Pick<HookApi, "memo">,
  context: Parameters<HookApi["memo"]>[2],
  tool: string,
  args: JsonObject,
  preview?: Preview,
): Promise<{ key: string; draftJson?: string }> {
  const argumentsJson = JSON.stringify(args);
  const key = await digest(tool, argumentsJson);
  const memo = `approvals.preview.${key}`;
  const saved = await api.memo<{ key: string; draftJson: string }>(memo, context);
  if (saved !== undefined) {
    return saved;
  }
  if (preview === undefined || (await api.memo(`approvals.until.${key}`, context)) !== undefined) {
    return { key };
  }
  const draft = await preview(tool, args);
  if (draft === undefined) {
    return { key };
  }
  const draftJson = JSON.stringify(draft);
  const version = await digest(tool, `${argumentsJson}\n${draftJson}`);
  return api.memo(memo, { key: version, draftJson }, context);
}

/**
 * Parks gated tool calls until the owner approves or refuses those exact arguments, or the wait expires.
 */
export function approvalExtension(
  needsApproval: (
    tool: string,
    args: JsonObject,
    api: HookApi,
    context: Parameters<HookApi["memo"]>[2],
  ) => boolean | Promise<boolean | { tool: string; args: JsonObject; reason?: string }>,
  identity: (
    task: TaskId,
  ) => Promise<Pick<ApprovalAsk, "owner" | "requester" | "prompts" | "resultTaskId">>,
  ask: (request: ApprovalAsk) => Promise<ApprovalDecision | undefined>,
  received: (taskId: string, key: string) => void,
  preview?: Preview,
) {
  return defineExtension({
    name: "approvals",
    hooks: [
      hook(ToolTask, {
        beforeTool: async (call, api, context) => {
          const input: JsonObject = isJsonObject(call.arguments) ? call.arguments : {};
          const needed = await needsApproval(call.name, input, api, context);
          if (!needed) {
            return undefined;
          }
          const { tool, args, reason } =
            needed === true ? { tool: call.name, args: input, reason: undefined } : needed;
          const argumentsJson = JSON.stringify(withReasonSaid(args, reason));
          const version = await approvalVersion(api, context, tool, args, preview);
          const { key } = version;
          const until = await api.memo(`approvals.until.${key}`, api.now() + WAIT_MS, context);
          const state = await api.readSignal(Approval, key, context);
          if (state === undefined) {
            const who = await identity(api.taskId);
            // Runs again on every wake; Control deduplicates by (agent_id, task_id, key) and returns any committed decision.
            const taskId = String(api.taskId);
            const existing = await ask({
              ...who,
              taskId,
              ...version,
              tool,
              argumentsJson,
              until,
            });
            if (existing !== undefined) {
              return existing.allow ? undefined : { block: refusal(existing) };
            }
            return { sleep: { signals: [Approval.key(key)], until } };
          }
          if (state.kind === "expired") {
            return { block: UNANSWERED };
          }
          received(String(api.taskId), key);
          return state.value.allow ? undefined : { block: refusal(state.value) };
        },
      }),
    ],
  });
}

export async function digest(name: string, argumentsJson: string): Promise<string> {
  const bytes = new TextEncoder().encode(`${name}\n${argumentsJson}`);
  const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  return [...hash].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** The call that asked. Calls with the same tool and arguments share a key, so a key alone may not say which. */
export type AskingCall = { agentId: string; taskId: string };

/** The very version of a call that was approved. */
export type ApprovedCall = AskingCall & { key: string };

/** Which call a decision is about, if it says so. `isNeeded` refuses one that does not. */
export function readAskingCall(
  body: JsonObject,
  isNeeded: boolean,
): AskingCall | Error | undefined {
  const { agentId, taskId } = body;
  if (agentId === undefined && taskId === undefined && !isNeeded) {
    return undefined;
  }
  return typeof agentId === "string" &&
    agentId !== "" &&
    typeof taskId === "string" &&
    taskId !== ""
    ? { agentId, taskId }
    : new Error("agentId and taskId must both say which call this is about");
}

export class ApprovalConflict extends Error {
  override name = "ApprovalConflict";
}

/** What `edit` changes in the email on the card of a call, if anything. */
export function changesOn(
  { argumentsJson, draftJson }: Pick<ApprovalAsk, "argumentsJson" | "draftJson">,
  edit: MailEdit,
): MailEdit | undefined {
  try {
    return mailChanges(
      parseJsonObject(argumentsJson),
      draftJson === undefined ? undefined : parseJsonObject(draftJson),
      edit,
    );
  } catch (error) {
    throw new ApprovalConflict(formatError(error));
  }
}

/** A whole key, as Slack messages and Pi plugins from before `AskingCall` send it alone. The CLI sends a prefix. */
export const WHOLE_KEY = /^[0-9a-f]{64}$/;

/**
 * The one call that ever had `key`. `asked` is all of its owner's records of it, so that a decision meant for a call
 * that is over never reaches another one with the same arguments.
 */
export function onlyCall(asked: ReadonlyArray<AskingCall>, key: string): AskingCall {
  const [only, another] = asked;
  if (only === undefined) {
    throw new ApprovalConflict(`No pending approval ${key}`);
  }
  if (another !== undefined) {
    throw new ApprovalConflict(
      "The same call was asked for more than once. Decide on the page, or send !approvals in Slack for new buttons",
    );
  }
  return only;
}

/** The approval a decision is about: one that waits, or one decided the same way whose agent was not told yet. */
export function approvalToDecide(
  { pending, recent }: Record<"pending" | "recent", ReadonlyArray<ApprovalRecord>>,
  { prefix, allow, of }: { prefix: string; allow: boolean; of: AskingCall | undefined },
  now: number,
): ApprovalRecord {
  const isMeant = (one: ApprovalRecord) =>
    one.key.startsWith(prefix) &&
    (of === undefined || (one.agentId === of.agentId && one.taskId === of.taskId));
  const waiting = pending.filter(
    (one) => isMeant(one) && approvalPhaseOf(one, now).kind === "pending",
  );
  if (waiting.length > 1) {
    throw new ApprovalConflict(`${prefix} matches ${waiting.length} approvals`);
  }
  const untold = recent.filter(
    (one) => isMeant(one) && approvalPhaseOf(one, now).kind === "decided",
  );
  const found = waiting[0] ?? (untold.length === 1 ? untold[0] : undefined);
  if (found === undefined) {
    throw new ApprovalConflict(
      of === undefined
        ? `No pending approval ${prefix}`
        : "No pending approval for this call. It was already decided, stopped or expired.",
    );
  }
  if (found.decision !== undefined && found.decision.allow !== allow) {
    throw new ApprovalConflict(
      `This call was already ${found.decision.allow ? "approved" : "refused"}`,
    );
  }
  return found;
}
