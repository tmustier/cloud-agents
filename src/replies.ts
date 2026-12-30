import { LiveDoc, ROOT_CONVERSATION_ID } from "@earendil-works/pi-durable";
import type { CommitChange } from "@earendil-works/pi-durable";
import { isJsonObject } from "./parse";
import { NO_REPLY } from "./outcome";
import { deriveChildResultOperationId, formatChildResultMessage, childAnswer } from "./protocol";
import type { ChildResultPayload } from "./protocol";

export const INDEX_OUTSTANDING = `CREATE INDEX IF NOT EXISTS outstanding_replies
  ON pending_replies(delivered_at) WHERE delivered_at IS NULL`;

export const OUTSTANDING = `SELECT operation_id, parent_id, task_id, signal_key, slack_channel, slack_thread_ts
  FROM pending_replies WHERE delivered_at IS NULL ORDER BY rowid`;

export type PendingReplyRow = {
  operation_id: string;
  parent_id: string | null;
  task_id: string | null;
  signal_key: string | null;
  slack_channel: string | null;
  slack_thread_ts: string | null;
};

// Pi keeps only the latest runFailure. Its inputs, unlike queued withdrawals in the same commit, belonged to that run.
export function failedRun(changes: ReadonlyArray<CommitChange>) {
  if (
    !changes.some((change) => change.type === "submission" && change.value.status === "unanswered")
  ) {
    return undefined;
  }
  for (const change of changes) {
    if (
      change.type === "document" &&
      change.kind === "change" &&
      change.record.kind === LiveDoc.definition.kind &&
      change.conversationId === ROOT_CONVERSATION_ID
    ) {
      const failure = change.value["runFailure"];
      if (
        isJsonObject(failure) &&
        typeof failure["taskId"] === "number" &&
        Array.isArray(failure["inputs"])
      ) {
        return {
          taskId: failure["taskId"],
          inputs: failure["inputs"].filter((id): id is number => typeof id === "number"),
        };
      }
    }
  }
  return undefined;
}

type Replies = {
  outstanding: () => Array<PendingReplyRow>;
  wait: (id: string) => Promise<ChildResultPayload | undefined>;
  settlement: (id: string) => Promise<string | undefined>;
  current: (id: string) => boolean;
  message: (parent: string, id: string, text: string) => Promise<void>;
  signal: (parent: string, task: string, key: string, payload: ChildResultPayload) => Promise<void>;
  slack: (
    channel: string,
    thread: string,
    payload: ChildResultPayload,
    ids: Array<string>,
  ) => Promise<void>;
  delivered: (ids: Array<string>) => void;
};

function asynchronous(row: PendingReplyRow): boolean {
  return (
    row.parent_id !== null &&
    row.task_id === null &&
    row.signal_key === null &&
    row.slack_channel === null
  );
}

function sameRecipient(row: PendingReplyRow, other: PendingReplyRow): boolean {
  if (row.parent_id !== null) {
    return asynchronous(other) && other.parent_id === row.parent_id;
  }
  return (
    other.parent_id === null &&
    other.slack_channel === row.slack_channel &&
    other.slack_thread_ts === row.slack_thread_ts
  );
}

async function sharingSettlement(
  replies: Replies,
  row: PendingReplyRow,
  key: string,
): Promise<Array<string>> {
  // Pi commits all inputs' answers in one transaction. Read the rows *after* seeing settlement:
  // a steer may have joined after the first scan, even after harness.pending().
  const ids: Array<string> = [];
  for (const other of replies.outstanding()) {
    if (
      sameRecipient(row, other) &&
      (other.operation_id === row.operation_id ||
        (await replies.settlement(other.operation_id)) === key)
    ) {
      ids.push(other.operation_id);
    }
  }
  return ids;
}

/** An agent with nothing to say to a message wakes nobody with that. Whoever started it still hears that it is done. */
const isNothing = (payload: ChildResultPayload, ids: ReadonlyArray<string>): boolean =>
  payload.status === "done" &&
  payload.text?.trim() === NO_REPLY &&
  ids.every((id) => id.startsWith("msg:"));

/** Returns whether delivery needs another attempt. */
export async function flushReplies(
  replies: Replies,
  pending: Pick<ReadonlySet<string>, "has">,
): Promise<boolean> {
  let retry = false;
  const attempted = new Set<string>();
  for (const row of replies.outstanding()) {
    const id = row.operation_id;
    if (pending.has(id) || attempted.has(id)) {
      continue;
    }
    try {
      const saved = await replies.wait(id);
      if (saved === undefined) {
        continue;
      }
      const payload = childAnswer(saved);
      let ids = [id];
      let settlement: string | undefined;
      if (asynchronous(row) || (row.parent_id === null && row.slack_channel !== null)) {
        settlement = await replies.settlement(id);
        if (settlement === undefined && payload.status === "done") {
          throw new Error(`Missing answer for ${id}`);
        }
        if (settlement !== undefined) {
          ids = await sharingSettlement(replies, row, settlement);
          if (!ids.includes(id)) {
            continue;
          }
          for (const member of ids) {
            attempted.add(member);
          }
        }
      }
      if (!replies.current(id)) {
        retry = true;
        continue;
      }
      if (row.parent_id !== null) {
        if (row.task_id !== null && row.signal_key !== null) {
          await replies.signal(row.parent_id, row.task_id, row.signal_key, payload);
        } else {
          if (!isNothing(payload, ids)) {
            await replies.message(
              row.parent_id,
              deriveChildResultOperationId(payload.childId, settlement ?? id),
              formatChildResultMessage(payload, ids, settlement !== undefined),
            );
          }
        }
      }
      if (row.slack_channel !== null && row.slack_thread_ts !== null) {
        await replies.slack(row.slack_channel, row.slack_thread_ts, payload, ids);
      }
      replies.delivered(ids);
    } catch {
      retry = true;
    }
  }
  return retry;
}

export function replyQueue(): typeof flushReplies {
  let tail = Promise.resolve(false);
  return (replies, pending) => {
    const run = () => flushReplies(replies, pending);
    tail = tail.then(run, run);
    return tail;
  };
}
