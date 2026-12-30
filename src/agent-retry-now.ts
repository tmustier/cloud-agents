import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context";
import {
  defineDoc,
  InboxDoc,
  LiveDoc,
  ROOT_CONVERSATION_ID as root,
} from "@earendil-works/pi-durable";
import type { Harness, SubmissionId, TaskId } from "@earendil-works/pi-durable";

type Retry = {
  operationId: string;
  at: number;
  previous?: TaskId;
  inputs: Array<string>;
  lent: Array<SubmissionId>;
};

// Pi has no way to end a wait early: a continue after abort takes its place. An abort normally withdraws queued inputs.
const Retrying = defineDoc<Retry>({
  kind: "cloud.retrying",
  version: 1,
  scope: "session",
  initial: () => ({ operationId: "", at: 0, inputs: [], lent: [] }),
  checkpointWhen: () => true,
});

/** Protects the queue through the abort and remembers whose replies the continuation will take over. */
export function prepareRetry(
  pi: Harness,
): Promise<boolean | { abort: boolean; operationId: string }> {
  return pi.commit(async (tx) => {
    if (!(await tx.conversation(root))) {
      return false;
    }
    const { run, runFailure, generation } = await tx.doc(LiveDoc, root);
    if (run === undefined && runFailure === undefined) {
      return false;
    }
    if (run !== undefined && generation?.retry === undefined) {
      return true;
    }
    const retry = await tx.doc(Retrying);
    retry.operationId = `retry:${crypto.randomUUID()}`;
    retry.at = Date.now();
    for (const id of run?.inputs ?? runFailure?.inputs ?? []) {
      const input = await tx.submission(id);
      if (input?.requestId !== undefined) {
        retry.inputs.push(input.requestId);
      }
    }
    if (run !== undefined) {
      retry.previous = run.taskId;
      for (const item of (await tx.doc(InboxDoc, root)).items) {
        if (item.mode !== "write" && item.onAbort === undefined) {
          item.onAbort = "keep";
          retry.lent.push(item.id);
        }
      }
    }
    return { abort: run !== undefined, operationId: retry.operationId };
  }, context);
}

/** Finish a retry whose abort committed, or undo just the borrowed flags if it didn't. `accepted` is idempotent. */
export async function finishRetry(
  pi: Harness,
  accepted: (retry: Readonly<Retry>) => void,
): Promise<boolean> {
  const retry = await pi.snapshot(Retrying, context);
  if (retry === undefined) {
    return false;
  }
  let admitted =
    (await pi.commit((tx) => tx.submissionByRequest(root, retry.operationId), context)) !==
    undefined;
  if (
    !admitted &&
    retry.previous !== undefined &&
    (await pi.getTask(retry.previous, context))?.abortRequested
  ) {
    await pi.waitForTask(retry.previous, context);
    const live = await pi.snapshot(LiveDoc, root, context);
    if (live?.runFailure?.taskId === retry.previous && live.run === undefined) {
      const conversation = await pi.root(context);
      await conversation.submit({ type: "continue", requestId: retry.operationId }, context);
      admitted = true;
    }
  }
  if (admitted) {
    accepted(retry);
  }
  await pi.commit(async (tx) => {
    if (retry.lent.length > 0) {
      const lent = new Set(retry.lent);
      for (const item of (await tx.doc(InboxDoc, root)).items) {
        if (item.mode !== "write" && lent.has(item.id)) {
          delete item.onAbort;
        }
      }
    }
    await tx.retireDoc(Retrying);
  }, context);
  return admitted;
}
