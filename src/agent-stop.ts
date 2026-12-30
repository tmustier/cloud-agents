import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context";
import { copyJson } from "@earendil-works/chord/json";
import {
  defineDoc,
  InboxDoc,
  LiveDoc,
  ROOT_CONVERSATION_ID as root,
} from "@earendil-works/pi-durable";
import type { Harness, JsonObject, SubmissionId, TaskId } from "@earendil-works/pi-durable";
import { isJsonObject } from "./parse.ts";
import { toUnread } from "./timeline-view.ts";
import type { UnreadMessage } from "./timeline-view.ts";

type Waiting = { id: SubmissionId; data: JsonObject; text: string };
type Stop = { by: string; at: number; task?: TaskId; waiting: Array<Waiting> };

export type StopPlan =
  | { readonly kind: "alreadySettled" }
  | { readonly kind: "nothingActive" }
  | { readonly kind: "prepared" };

// Pi's abort drops the queued content in the commit that marks it unanswered. Its withdrawal receipt is only in memory.
const Stopping = defineDoc<Stop>({
  kind: "cloud.stopping",
  version: 1,
  scope: "session",
  initial: () => ({ by: "", at: 0, waiting: [] }),
  checkpointWhen: () => true,
});

/** Saves what a Stop could withdraw. A catch-up that names only settled submissions has no effect. */
export function prepareStop(
  pi: Harness,
  by: string,
  onlyPending?: ReadonlyArray<string>,
): Promise<StopPlan> {
  return pi.commit(async (tx): Promise<StopPlan> => {
    if (!(await tx.conversation(root))) {
      return { kind: "alreadySettled" };
    }
    if (onlyPending !== undefined) {
      let pending = false;
      for (const id of onlyPending) {
        const item = await tx.submissionByRequest(root, id);
        if (item?.status === "queued" || item?.status === "placed") {
          pending = true;
          break;
        }
      }
      if (!pending) {
        return { kind: "alreadySettled" };
      }
    }
    const { run } = await tx.doc(LiveDoc, root);
    const { items } = await tx.doc(InboxDoc, root);
    if (run === undefined && items.length === 0) {
      return { kind: "nothingActive" };
    }
    const stop = await tx.doc(Stopping);
    stop.at = Date.now();
    stop.by = by;
    if (run !== undefined && !(await tx.task(run.taskId))?.abortRequested) {
      stop.task = run.taskId;
    }
    for (const item of items) {
      if (
        item.mode === "write" ||
        item.onAbort === "keep" ||
        item.entry?.kind !== "cloud.message"
      ) {
        continue;
      }
      const data = copyJson(item.entry.data);
      if (!isJsonObject(data) || data["source"] !== "user") {
        continue;
      }
      const text =
        typeof item.content === "string"
          ? item.content
          : item.content.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("\n\n");
      stop.waiting.push({ id: item.id, data, text });
    }
    return { kind: "prepared" };
  }, context);
}

/** Finishes a Stop, also on reopen. A queued input Pi placed before the abort is not a withdrawal. */
export async function recordStop(pi: Harness): Promise<Array<UnreadMessage>> {
  const stop = await pi.snapshot(Stopping, context);
  if (!stop) {
    return [];
  }
  return pi.commit(async (tx) => {
    const aborted = stop.task !== undefined && (await tx.task(stop.task))?.abortRequested;
    const withdrawn: Array<Waiting> = [];
    for (const waiting of stop.waiting) {
      const submission = await tx.submission(waiting.id);
      if (
        submission?.status === "unanswered" &&
        submission.reason === "aborted" &&
        submission.entry === undefined
      ) {
        withdrawn.push(waiting);
      }
    }
    if (aborted) {
      await tx.appendEntry(root, { kind: "cloud.stopped", data: { at: stop.at, author: stop.by } });
    }
    const unread: Array<UnreadMessage> = [];
    for (const { data, text } of withdrawn) {
      await tx.appendEntry(root, { kind: "cloud.withdrawn", data: { ...data, text, at: stop.at } });
      if (data["requester"] === stop.by) {
        unread.push(toUnread(text, data));
      }
    }
    await tx.retireDoc(Stopping);
    return unread;
  }, context);
}
