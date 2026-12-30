import type { Observation } from "everystate";
import { expect, it } from "vite-plus/test";
import { decideRetryRecovery } from "../src/agent-retry-now.ts";
import { RunControl } from "../src/run-control.ts";
import type { Admission } from "../src/run-control.ts";
import { assertConforms } from "./conform.ts";
import { fc } from "./property.ts";

function memoryKv(): Pick<SyncKvStorage, "get" | "put" | "delete"> {
  const map = new Map<string, unknown>();
  return {
    get: <T>(key: string) =>
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- As with SyncKvStorage, the caller names what is stored.
      map.get(key) as T | undefined,
    put: (key: string, value: unknown) => {
      map.set(key, structuredClone(value));
    },
    delete: (key: string) => map.delete(key),
  };
}

function sampleAdmission(operationId: string): Admission {
  return {
    operationId,
    byOwner: true,
    owner: "owner-1",
    source: "user",
    text: `Message ${operationId}`,
    closed: [],
  };
}

function createHarness() {
  const kv = memoryKv();
  let control = new RunControl(kv);
  let stoppingDoc = false;
  let retryingDoc = false;
  let lentKeep = false;
  let piRun: "idle" | "running" | "aborted" = "idle";
  let submitted = false;
  let acceptedCount = 0;
  let retryOutcome: "none" | "pending" | "aborted" | "continued" = "none";
  let opSeq = 0;
  const trace: Array<Observation> = [];

  const snapshot = () => ({
    op: control.phase.kind,
    stopped: control.stopped,
    admittingDoc: control.pendingAdmission !== undefined,
    stoppingDoc,
    retryingDoc,
    needsPiRecovery: control.needsRecovery && control.pendingAdmission === undefined,
    suppressReconcile: control.suppressesReconcile,
    lentKeep,
    piRun,
    submitted,
    acceptedCount,
    retryOutcome,
  });

  const observe = (action: string, params?: Array<unknown>) => {
    trace.push({
      action,
      ...(params !== undefined && params.length > 0 && { params }),
      state: snapshot(),
    });
  };

  const canStart = () => control.phase.kind === "idle" && !control.needsRecovery;

  const beginAdmission = () => {
    if (!canStart()) {
      return;
    }
    opSeq += 1;
    const operationId = `op-${opSeq}`;
    control.enter({ kind: "admitting", operationId });
    control.applyStorage({ kind: "beginAdmission", admission: sampleAdmission(operationId) });
    submitted = false;
    acceptedCount = 0;
    observe("BeginAdmission");
  };

  const submitAccepted = () => {
    if (control.phase.kind !== "admitting" || control.pendingAdmission === undefined || submitted) {
      return;
    }
    submitted = true;
    piRun = "running";
    observe("SubmitAccepted");
  };

  const commitAdmission = () => {
    if (
      control.phase.kind !== "admitting" ||
      control.pendingAdmission === undefined ||
      !submitted ||
      acceptedCount >= 2
    ) {
      return;
    }
    control.applyStorage({ kind: "commitAdmission" });
    control.leave(false);
    submitted = false;
    acceptedCount += 1;
    observe("CommitAdmission");
  };

  const discardAdmission = () => {
    if (control.phase.kind !== "admitting" || control.pendingAdmission === undefined || submitted) {
      return;
    }
    control.applyStorage({ kind: "discardAdmission" });
    control.leave(false);
    observe("DiscardAdmission");
  };

  const failAdmission = () => {
    if (control.phase.kind !== "admitting" || control.pendingAdmission === undefined) {
      return;
    }
    control.leave(true);
    observe("FailAdmission");
  };

  const markStopped = () => {
    if (!canStart() || control.stopped) {
      return;
    }
    control.applyStorage({ kind: "markStopped" });
    observe("MarkStopped");
  };

  const beginStop = () => {
    if (!canStart() || stoppingDoc || piRun !== "running") {
      return;
    }
    control.enter({ kind: "stopping", by: "owner-1" });
    stoppingDoc = true;
    observe("BeginStop");
  };

  const abortPiForStop = () => {
    if (control.phase.kind !== "stopping" || !stoppingDoc || piRun !== "running") {
      return;
    }
    piRun = "aborted";
    observe("AbortPiForStop");
  };

  const finishStop = () => {
    if (control.phase.kind !== "stopping" || !stoppingDoc) {
      return;
    }
    stoppingDoc = false;
    control.leave(false);
    observe("FinishStop");
  };

  const failStop = () => {
    if (control.phase.kind !== "stopping" || !stoppingDoc) {
      return;
    }
    control.leave(true);
    observe("FailStop");
  };

  const beginRetry = () => {
    if (!canStart() || retryingDoc || (piRun !== "running" && piRun !== "aborted")) {
      return;
    }
    opSeq += 1;
    control.enter({ kind: "retrying" });
    control.updateRetrying(`retry-${opSeq}`);
    retryingDoc = true;
    lentKeep = piRun === "running";
    retryOutcome = "pending";
    observe("BeginRetry");
  };

  const retryAbortPi = () => {
    if (
      control.phase.kind !== "retrying" ||
      !retryingDoc ||
      piRun !== "running" ||
      retryOutcome !== "pending"
    ) {
      return;
    }
    piRun = "aborted";
    retryOutcome = "aborted";
    observe("RetryAbortPi");
  };

  const retryContinuePi = () => {
    if (
      control.phase.kind !== "retrying" ||
      !retryingDoc ||
      piRun !== "aborted" ||
      (retryOutcome !== "pending" && retryOutcome !== "aborted")
    ) {
      return;
    }
    piRun = "running";
    retryOutcome = "continued";
    observe("RetryContinuePi");
  };

  const applyRetryFinish = () => {
    const decision = decideRetryRecovery({
      admitted: retryOutcome === "continued",
      previousTaskAborted: retryOutcome === "aborted",
      failedMatchesPrevious: retryOutcome === "aborted" && piRun === "aborted",
      runActive: piRun === "running",
    });
    if (decision === "submitContinue") {
      piRun = "running";
    }
    if (decision !== "discard") {
      control.applyStorage({ kind: "clearStopped" });
    }
    retryingDoc = false;
    lentKeep = false;
    retryOutcome = "none";
  };

  const finishRetry = () => {
    if (control.phase.kind !== "retrying" || !retryingDoc) {
      return;
    }
    applyRetryFinish();
    control.leave(false);
    observe("FinishRetry");
  };

  const failRetry = () => {
    if (control.phase.kind !== "retrying" || !retryingDoc) {
      return;
    }
    control.leave(true);
    observe("FailRetry");
  };

  const piRunEnds = (nextRun: "idle" | "aborted") => {
    if (!canStart() || piRun !== "running") {
      return;
    }
    piRun = nextRun;
    observe("PiRunEnds", [nextRun]);
  };

  const crash = () => {
    if (control.phase.kind === "idle") {
      return;
    }
    // Simulate DO eviction and reopen: volatile phase resets, onStart schedules Pi recovery if docs remain.
    control = new RunControl(kv);
    if (stoppingDoc || retryingDoc) {
      control.enter({ kind: "stopping", by: "reopen" });
      control.leave(true);
    }
    observe("Crash");
  };

  const recover = async () => {
    if (control.phase.kind !== "idle" || !control.needsRecovery) {
      return;
    }
    await control.serialize(
      async () => {
        if (stoppingDoc) {
          stoppingDoc = false;
        }
        if (retryingDoc) {
          applyRetryFinish();
        }
        if (control.pendingAdmission !== undefined) {
          if (submitted) {
            control.applyStorage({ kind: "commitAdmission" });
            submitted = false;
            acceptedCount += 1;
          } else {
            control.applyStorage({ kind: "discardAdmission" });
          }
        }
      },
      async () => {},
    );
    observe("Recover");
  };

  return {
    trace,
    beginAdmission,
    submitAccepted,
    commitAdmission,
    discardAdmission,
    failAdmission,
    markStopped,
    beginStop,
    abortPiForStop,
    finishStop,
    failStop,
    beginRetry,
    retryAbortPi,
    retryContinuePi,
    finishRetry,
    failRetry,
    piRunEnds,
    crash,
    recover,
  };
}

it("conforms to RunControl.tla across admission, stop, retry, non-eviction failure, and crash recovery", async () => {
  const h = createHarness();

  // Normal admission -> stop with non-eviction failure -> recovery
  h.beginAdmission();
  h.submitAccepted();
  h.commitAdmission();
  h.markStopped();
  h.beginStop();
  h.abortPiForStop();
  h.failStop();
  await h.recover();

  // Retry from aborted run -> fail mid-retry -> recover -> retry from running with abort + crash -> recover
  h.beginRetry();
  h.retryContinuePi();
  h.failRetry();
  await h.recover();

  h.beginRetry();
  h.retryAbortPi();
  h.crash();
  await h.recover();

  // Admission interrupted after Pi submit -> recovered once
  h.beginAdmission();
  h.submitAccepted();
  h.failAdmission();
  await h.recover();

  // Admission discarded before Pi submit
  h.beginAdmission();
  h.discardAdmission();

  assertConforms("RunControl", h.trace);
  expect(h.trace.length).toBeGreaterThan(15);
});

it("conforms to RunControl.tla under generated interleavings", async () => {
  const stepArb = fc.constantFrom(
    "beginAdmission" as const,
    "submitAccepted" as const,
    "commitAdmission" as const,
    "discardAdmission" as const,
    "failAdmission" as const,
    "markStopped" as const,
    "beginStop" as const,
    "abortPiForStop" as const,
    "finishStop" as const,
    "failStop" as const,
    "beginRetry" as const,
    "retryAbortPi" as const,
    "retryContinuePi" as const,
    "finishRetry" as const,
    "failRetry" as const,
    "piRunEndsIdle" as const,
    "piRunEndsAborted" as const,
    "crash" as const,
    "recover" as const,
  );

  await fc.assert(
    fc.asyncProperty(fc.array(stepArb, { minLength: 1, maxLength: 35 }), async (steps) => {
      const h = createHarness();
      for (const step of steps) {
        switch (step) {
          case "beginAdmission":
            h.beginAdmission();
            break;
          case "submitAccepted":
            h.submitAccepted();
            break;
          case "commitAdmission":
            h.commitAdmission();
            break;
          case "discardAdmission":
            h.discardAdmission();
            break;
          case "failAdmission":
            h.failAdmission();
            break;
          case "markStopped":
            h.markStopped();
            break;
          case "beginStop":
            h.beginStop();
            break;
          case "abortPiForStop":
            h.abortPiForStop();
            break;
          case "finishStop":
            h.finishStop();
            break;
          case "failStop":
            h.failStop();
            break;
          case "beginRetry":
            h.beginRetry();
            break;
          case "retryAbortPi":
            h.retryAbortPi();
            break;
          case "retryContinuePi":
            h.retryContinuePi();
            break;
          case "finishRetry":
            h.finishRetry();
            break;
          case "failRetry":
            h.failRetry();
            break;
          case "piRunEndsIdle":
            h.piRunEnds("idle");
            break;
          case "piRunEndsAborted":
            h.piRunEnds("aborted");
            break;
          case "crash":
            h.crash();
            break;
          case "recover":
            await h.recover();
            break;
        }
      }
      if (h.trace.length > 0) {
        assertConforms("RunControl", h.trace);
      }
    }),
  );
});
