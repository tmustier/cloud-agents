import type { JsonObject } from "@earendil-works/pi-durable";
import { refusal, UNANSWERED } from "./approvals.ts";
import type { ApprovalDecision } from "./approvals.ts";
import type { CatalogTool } from "./connector-policy.ts";
import type { ConnectorAnswer } from "./connector-question.ts";
import { readMailEdit } from "./mail-edit.ts";
import type { MailEdit } from "./mail-edit.ts";
import { isJsonObject } from "./parse.ts";
import type { ApprovalAddress } from "./run-control.ts";

export type MailService = "gmail" | "superhuman";

/** Durable checkpoint saved when `#callConnector` parks for a revised mail or connector question. */
export type ConnectorCheckpoint =
  | {
      readonly kind: "revised_mail";
      readonly key: string;
      readonly mail: MailService;
      readonly args?: JsonObject;
      readonly name?: string;
      readonly edited?: MailEdit;
    }
  | {
      readonly kind: "connector_question";
      readonly key: string;
      readonly mail: MailService | null;
      readonly args?: JsonObject;
      readonly name?: string;
      readonly edited?: MailEdit;
      readonly answer: ConnectorAnswer;
      readonly sending?: JsonObject;
    };

export type ConnectorWakeState =
  | {
      readonly kind: "fresh";
      readonly tool: CatalogTool;
      readonly args: JsonObject;
    }
  | {
      readonly kind: "resumed";
      readonly phase: ConnectorCheckpoint["kind"];
      readonly key: string;
      readonly tool: CatalogTool;
      readonly args: JsonObject;
      readonly edited?: MailEdit;
      readonly answer?: ConnectorAnswer;
      readonly answered?: JsonObject;
    }
  | { readonly kind: "blocked"; readonly message: string };

const MISSING_CONFIRMATION =
  "The original connector confirmation is no longer available. Nothing sent.";
const CORRUPT_CONFIRMATION = "The connector confirmation could not be restored. Nothing sent.";

function parseConnectorAnswer(value: unknown): ConnectorAnswer | undefined {
  if (!isJsonObject(value) || !isJsonObject(value["inputResponses"])) {
    return undefined;
  }
  return {
    inputResponses: value["inputResponses"],
    ...(typeof value["requestState"] === "string" && {
      requestState: value["requestState"],
    }),
  };
}

/**
 * Parses a connector park checkpoint, supporting both tagged `ConnectorCheckpoint` values and
 * legacy untagged checkpoints saved before tagging.
 */
export function parseConnectorCheckpoint(
  saved: unknown,
  expectedKey: string,
  askedTool: CatalogTool,
):
  | { readonly ok: true; readonly checkpoint: ConnectorCheckpoint; readonly tool: CatalogTool }
  | { readonly ok: false; readonly message: string } {
  let tool = askedTool;
  // Only the service's own question was on the card, not the email as it would go out.
  if (tool.gate !== "approve" && isJsonObject(saved) && saved["mail"] === null) {
    const { mail: _mail, ...unread } = tool;
    tool = unread;
  }
  if (
    !isJsonObject(saved) ||
    saved["key"] !== expectedKey ||
    saved["mail"] !== (tool.mail ?? null)
  ) {
    return { ok: false, message: MISSING_CONFIRMATION };
  }
  const args = isJsonObject(saved["args"]) ? saved["args"] : undefined;
  const name = typeof saved["name"] === "string" ? saved["name"] : undefined;
  if (name !== undefined) {
    tool = { ...tool, name };
  }
  let edited: MailEdit | undefined;
  try {
    edited = readMailEdit(saved["edited"]);
  } catch {
    return { ok: false, message: CORRUPT_CONFIRMATION };
  }
  const common = {
    key: expectedKey,
    ...(args !== undefined && { args }),
    ...(name !== undefined && { name }),
    ...(edited !== undefined && { edited }),
  };

  const kind = saved["kind"];
  if (kind === "connector_question" || (kind === undefined && saved["answer"] !== undefined)) {
    const answer = parseConnectorAnswer(saved["answer"]);
    if (answer === undefined) {
      return { ok: false, message: CORRUPT_CONFIRMATION };
    }
    const sending = isJsonObject(saved["sending"]) ? saved["sending"] : undefined;
    return {
      ok: true,
      tool,
      checkpoint: {
        ...common,
        kind: "connector_question",
        mail: tool.mail ?? null,
        answer,
        ...(sending !== undefined && { sending }),
      },
    };
  }

  if (kind === "revised_mail" || kind === undefined) {
    if (tool.mail === undefined || saved["answer"] !== undefined) {
      return { ok: false, message: CORRUPT_CONFIRMATION };
    }
    return {
      ok: true,
      tool,
      checkpoint: {
        ...common,
        kind: "revised_mail",
        mail: tool.mail,
      },
    };
  }

  return { ok: false, message: CORRUPT_CONFIRMATION };
}

/** Serializes a typed `ConnectorCheckpoint` to a plain `JsonObject` for `ToolPark.checkpoint`. */
export function buildConnectorCheckpoint(input: {
  readonly key: string;
  readonly tool: CatalogTool;
  readonly askedTool: CatalogTool;
  readonly args: JsonObject;
  readonly askedArgs: JsonObject;
  readonly edited?: MailEdit;
  readonly answer?: ConnectorAnswer;
  readonly sending?: JsonObject;
}): JsonObject {
  const { key, tool, askedTool, args, askedArgs, edited, answer, sending } = input;
  const kind: ConnectorCheckpoint["kind"] =
    answer !== undefined ? "connector_question" : "revised_mail";
  return {
    kind,
    key,
    mail: tool.mail ?? null,
    ...(args !== askedArgs && { args }),
    ...(tool !== askedTool && { name: tool.name }),
    ...(edited !== undefined && { edited }),
    ...(answer !== undefined && { answer }),
    ...(sending !== undefined && { sending }),
  };
}

/** Resolves the initial or resumed state of `#callConnector` from wake metadata, signal, and checkpoint. */
export function resolveConnectorWake(input: {
  readonly askedTool: CatalogTool;
  readonly askedArgs: JsonObject;
  readonly wake?: { readonly reason: string; readonly key?: string };
  readonly decision?:
    | { readonly kind: "value"; readonly value: ApprovalDecision }
    | { readonly kind: "expired" };
  readonly checkpoint: unknown;
}): ConnectorWakeState {
  const { askedTool, askedArgs, wake, decision, checkpoint } = input;
  if (wake === undefined) {
    return { kind: "fresh", tool: askedTool, args: askedArgs };
  }
  if (wake.reason !== "signal" || typeof wake.key !== "string") {
    return { kind: "blocked", message: UNANSWERED };
  }
  if (decision?.kind !== "value") {
    return { kind: "blocked", message: UNANSWERED };
  }
  if (!decision.value.allow) {
    return { kind: "blocked", message: refusal(decision.value) };
  }
  const parsed = parseConnectorCheckpoint(checkpoint, wake.key, askedTool);
  if (!parsed.ok) {
    return { kind: "blocked", message: parsed.message };
  }
  const { checkpoint: restored, tool } = parsed;
  const args = restored.args ?? askedArgs;
  if (restored.kind === "connector_question") {
    return {
      kind: "resumed",
      phase: "connector_question",
      key: restored.key,
      tool,
      args,
      ...(restored.edited !== undefined && { edited: restored.edited }),
      answer: restored.answer,
      ...(restored.sending !== undefined && { answered: restored.sending }),
    };
  }
  return {
    kind: "resumed",
    phase: "revised_mail",
    key: restored.key,
    tool,
    args,
    ...(restored.edited !== undefined && { edited: restored.edited }),
  };
}

export type OwnDraftRecord = {
  readonly draftId: string;
  readonly messageId: string;
};

const OWN_DRAFT_PREFIX = "ownDraft:";
const ownDraftKey = (taskId: string, key: string) => `${OWN_DRAFT_PREFIX}${taskId}:${key}`;

/** Manages `ownDraft:<taskId>:<key>` KV entries and clears orphaned entries once a run settles. */
export function ownDrafts(kv: Pick<SyncKvStorage, "get" | "put" | "delete" | "list">) {
  return {
    get: (taskId: string, key: string): OwnDraftRecord | undefined =>
      kv.get<OwnDraftRecord>(ownDraftKey(taskId, key)),
    put: (taskId: string, key: string, draft: OwnDraftRecord): void => {
      kv.put(ownDraftKey(taskId, key), draft);
    },
    forget: (taskId: string, key: string): void => {
      kv.delete(ownDraftKey(taskId, key));
    },
    clearAll: (): number => {
      let removed = 0;
      for (const [entryKey] of kv.list<OwnDraftRecord>({ prefix: OWN_DRAFT_PREFIX })) {
        kv.delete(entryKey);
        removed++;
      }
      return removed;
    },
  };
}

const OVERTAKING_KEY = "overtaking";
const addressKey = (call: ApprovalAddress) => `${call.taskId}:${call.key}`;

/** Tracks approval calls queued to be overtaken by an incoming owner message. */
export function overtakeQueue(kv: Pick<SyncKvStorage, "get" | "put" | "delete">) {
  return {
    hasPending: (): boolean => kv.get<Array<ApprovalAddress>>(OVERTAKING_KEY) !== undefined,
    list: (): ReadonlyArray<ApprovalAddress> | undefined =>
      kv.get<Array<ApprovalAddress>>(OVERTAKING_KEY),
    enqueue: (calls: ReadonlyArray<ApprovalAddress>): void => {
      if (calls.length === 0) {
        return;
      }
      const waiting = kv.get<Array<ApprovalAddress>>(OVERTAKING_KEY) ?? [];
      const merged = new Map<string, ApprovalAddress>(
        [...waiting, ...calls].map((call) => [addressKey(call), call]),
      );
      kv.put(OVERTAKING_KEY, [...merged.values()]);
    },
    complete: (settled: ReadonlyArray<ApprovalAddress>): void => {
      const current = kv.get<Array<ApprovalAddress>>(OVERTAKING_KEY);
      if (current === undefined) {
        return;
      }
      const done = new Set(settled.map(addressKey));
      const remaining = current.filter((call) => !done.has(addressKey(call)));
      if (remaining.length === 0) {
        kv.delete(OVERTAKING_KEY);
      } else {
        kv.put(OVERTAKING_KEY, remaining);
      }
    },
  };
}
