import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context";
import {
  defineDoc,
  InboxDoc,
  LiveDoc,
  ROOT_CONVERSATION_ID as root,
} from "@earendil-works/pi-durable";
import type { Harness, SubmissionId, TaskId } from "@earendil-works/pi-durable";

export type RetryRecord = {
  operationId: string;
  at: number;
  previous?: TaskId;
  inputs: Array<string>;
  lent: Array<SubmissionId>;
};

export type RetryPlan =
  | { readonly kind: "nothing" }
  | { readonly kind: "alreadyRunning" }
  | { readonly kind: "continue"; readonly operationId: string; readonly abortFirst: boolean };

export type RetryRecoveryAction = "alreadyAdmitted" | "submitContinue" | "discard";

export function decideRetryRecovery(input: {
  readonly admitted: boolean;
  readonly previousTaskAborted: boolean;
  readonly failedMatchesPrevious: boolean;
  readonly runActive: boolean;
}): RetryRecoveryAction {
  if (input.admitted) {
    return "alreadyAdmitted";
  }
  if (input.previousTaskAborted && input.failedMatchesPrevious && !input.runActive) {
    return "submitContinue";
  }
  return "discard";
}

// Pi has no way to end a wait early: a continue after abort takes its place. An abort normally withdraws queued inputs.
const Retrying = defineDoc<RetryRecord>({
  kind: "cloud.retrying",
  version: 1,
  scope: "session",
  initial: () => ({ operationId: "", at: 0, inputs: [], lent: [] }),
  checkpointWhen: () => true,
});

/** Protects the queue through the abort and remembers whose replies the continuation will take over. */
export function prepareRetry(pi: Harness): Promise<RetryPlan> {
  return pi.commit(async (tx): Promise<RetryPlan> => {
    if (!(await tx.conversation(root))) {
      return { kind: "nothing" };
    }
    const { run, runFailure, generation } = await tx.doc(LiveDoc, root);
    if (run === undefined && runFailure === undefined) {
      return { kind: "nothing" };
    }
    if (run !== undefined && generation?.retry === undefined) {
      return { kind: "alreadyRunning" };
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
    return { kind: "continue", abortFirst: run !== undefined, operationId: retry.operationId };
  }, context);
}

/** Finish a retry whose abort committed, or undo just the borrowed flags if it didn't. `accepted` is idempotent. */
export async function finishRetry(
  pi: Harness,
  accepted: (retry: Readonly<RetryRecord>) => void,
): Promise<boolean> {
  const retry = await pi.snapshot(Retrying, context);
  if (retry === undefined) {
    return false;
  }
  const alreadyAdmitted =
    (await pi.commit((tx) => tx.submissionByRequest(root, retry.operationId), context)) !==
    undefined;
  let previousTaskAborted = false;
  let failedMatchesPrevious = false;
  let runActive = false;
  if (!alreadyAdmitted && retry.previous !== undefined) {
    previousTaskAborted = (await pi.getTask(retry.previous, context))?.abortRequested === true;
    if (previousTaskAborted) {
      await pi.waitForTask(retry.previous, context);
      const live = await pi.snapshot(LiveDoc, root, context);
      failedMatchesPrevious = live?.runFailure?.taskId === retry.previous;
      runActive = live?.run !== undefined;
    }
  }
  const action = decideRetryRecovery({
    admitted: alreadyAdmitted,
    previousTaskAborted,
    failedMatchesPrevious,
    runActive,
  });
  if (action === "submitContinue") {
    const conversation = await pi.root(context);
    await conversation.submit({ type: "continue", requestId: retry.operationId }, context);
  }
  const admitted = action !== "discard";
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
