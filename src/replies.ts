import { NO_REPLY } from "./outcome";
import { deriveChildResultOperationId, formatChildResultMessage } from "./protocol";
import type { ChildResultPayload } from "./protocol";

export type PendingReplyRow = {
  operation_id: string;
  parent_id: string | null;
  task_id: string | null;
  signal_key: string | null;
  slack_channel: string | null;
  slack_thread_ts: string | null;
};

type Replies = {
  outstanding: () => Array<PendingReplyRow>;
  wait: (id: string) => Promise<ChildResultPayload | undefined>;
  answer: (id: string) => Promise<number | undefined>;
  message: (parent: string, id: string, text: string) => Promise<void>;
  signal: (parent: string, task: string, key: string, payload: ChildResultPayload) => Promise<void>;
  slack: (channel: string, thread: string, payload: ChildResultPayload) => Promise<void>;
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

async function sharingAnswer(
  replies: Replies,
  row: PendingReplyRow,
  answer: number,
): Promise<Array<string>> {
  // Pi commits all inputs' answers in one transaction. Read the rows *after* seeing settlement:
  // a steer may have joined after the first scan, even after harness.pending().
  const ids: Array<string> = [];
  for (const other of replies.outstanding()) {
    if (
      asynchronous(other) &&
      other.parent_id === row.parent_id &&
      (other.operation_id === row.operation_id ||
        (await replies.answer(other.operation_id)) === answer)
    ) {
      ids.push(other.operation_id);
    }
  }
  return ids;
}

/** An agent with nothing to say to a message wakes nobody with that. Whoever started it still hears that it is done. */
const isNothing = (payload: ChildResultPayload, ids: ReadonlyArray<string>): boolean =>
  payload.status === "done" &&
  payload.text === NO_REPLY &&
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
      const payload = await replies.wait(id);
      if (payload === undefined) {
        continue;
      }
      let ids = [id];
      if (row.parent_id !== null) {
        if (row.task_id !== null && row.signal_key !== null) {
          await replies.signal(row.parent_id, row.task_id, row.signal_key, payload);
        } else {
          let key = id;
          if (payload.status === "done" && asynchronous(row)) {
            const answer = await replies.answer(id);
            if (answer === undefined) {
              throw new Error(`Missing answer for ${id}`);
            }
            ids = await sharingAnswer(replies, row, answer);
            if (!ids.includes(id)) {
              continue;
            }
            for (const member of ids) {
              attempted.add(member);
            }
            key = `answer:${answer}`;
          }
          if (!isNothing(payload, ids)) {
            await replies.message(
              row.parent_id,
              deriveChildResultOperationId(payload.childId, key),
              formatChildResultMessage(payload, ids),
            );
          }
        }
      }
      if (row.slack_channel !== null && row.slack_thread_ts !== null) {
        await replies.slack(row.slack_channel, row.slack_thread_ts, payload);
      }
      replies.delivered(ids);
    } catch {
      retry = true;
    }
  }
  return retry;
}
