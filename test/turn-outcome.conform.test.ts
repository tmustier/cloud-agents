import type { Observation } from "everystate";
import { expect, it } from "vite-plus/test";
import type { Ask } from "../src/asks.ts";
import { Judging, NO_REPLY } from "../src/outcome.ts";
import {
  INITIAL_TURN_STATE,
  readTurnState,
  transitionTurn,
  writeTurnState,
} from "../src/turn-outcome.ts";
import type { TurnEvent, TurnState } from "../src/turn-outcome.ts";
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

function createHarness() {
  const kv = memoryKv();
  const judging = new Judging();
  let runGen = 0;
  let judgeGen = 0;
  let now = 1000;
  let through = 0;
  let directAlerted = false;
  const trace: Array<Observation> = [];

  const read = (): TurnState => readTurnState(kv);

  const snapshot = (state: TurnState) => ({
    phase: state.phase.kind,
    runGen,
    judgeGen,
    hasCarry:
      (state.phase.kind === "running" || state.phase.kind === "judging") &&
      state.phase.carry !== undefined,
    hasRetryRun: state.phase.kind === "failed",
    openQuestion: state.openQuestion !== undefined,
    selfArchive:
      (state.phase.kind === "running" || state.phase.kind === "judging") && state.phase.selfArchive,
    selfArchivePending: state.phase.kind === "settled" && state.phase.selfArchivePending,
    alert:
      state.phase.kind === "settled" || state.phase.kind === "failed"
        ? state.phase.alert.kind
        : "none",
    directAlerted,
  });

  const apply = (event: TurnEvent) => {
    const prev = read();
    const { state, effects } = transitionTurn(prev, event);
    const changed = state !== prev;
    if (changed) {
      writeTurnState(kv, state);
    }
    for (const effect of effects) {
      if (effect.kind === "cancelJudging") {
        judging.cancel();
        judgeGen = 0;
      } else if (effect.kind === "startJudging") {
        judgeGen = runGen;
      }
    }
    if (state.phase.kind === "settled" || state.phase.kind === "idle") {
      judgeGen = 0;
      directAlerted = false;
    } else if (state.phase.kind === "failed") {
      judgeGen = 0;
    }
    return { prev, state, changed };
  };

  const observe = (action: string, params?: Array<unknown>) => {
    trace.push({
      action,
      ...(params !== undefined && params.length > 0 && { params }),
      state: snapshot(read()),
    });
  };

  const startRun = (byOwner: boolean) => {
    if (runGen >= 3) {
      return;
    }
    now += 100;
    runGen += 1;
    directAlerted = false;
    apply({
      kind: "runStarted",
      text: `Request ${runGen}`,
      owed: true,
      byOwner,
      source: byOwner ? "user" : "schedule",
      at: now,
    });
    observe("RunStarted", [byOwner]);
  };

  const retryResume = () => {
    const cur = read();
    if (cur.phase.kind === "idle" || cur.phase.kind === "settled" || runGen >= 3) {
      return;
    }
    now += 100;
    runGen += 1;
    apply({ kind: "retryResumed", at: now });
    observe("RetryResumed");
  };

  const directAlert = () => {
    const cur = read();
    if ((cur.phase.kind !== "running" && cur.phase.kind !== "judging") || directAlerted) {
      return;
    }
    directAlerted = true;
    apply({
      kind: "directAlertSent",
      runAt: cur.phase.run.at,
      message: "Need your decision",
      openAsks: [],
    });
    observe("DirectAlertSent");
  };

  const replaceAsks = () => {
    const cur = read();
    if (cur.openQuestion === undefined) {
      return;
    }
    apply({ kind: "asksReplaced" });
    observe("AsksReplaced");
  };

  const requestSelfArchive = () => {
    const cur = read();
    if ((cur.phase.kind !== "running" && cur.phase.kind !== "judging") || cur.phase.selfArchive) {
      return;
    }
    apply({ kind: "selfArchiveRequested" });
    observe("SelfArchiveRequested");
  };

  const cancelSelfArchive = () => {
    const cur = read();
    const canCancel =
      ((cur.phase.kind === "running" || cur.phase.kind === "judging") && cur.phase.selfArchive) ||
      (cur.phase.kind === "settled" && cur.phase.selfArchivePending);
    if (!canCancel) {
      return;
    }
    apply({ kind: "selfArchiveCancelled" });
    observe("SelfArchiveCancelled");
  };

  const completeSelfArchive = () => {
    const cur = read();
    if (cur.phase.kind !== "settled" || !cur.phase.selfArchivePending) {
      return;
    }
    apply({ kind: "selfArchiveCompleted" });
    observe("SelfArchiveCompleted");
  };

  const endAnswered = () => {
    const cur = read();
    if (cur.phase.kind !== "running" && cur.phase.kind !== "judging") {
      return;
    }
    now += 50;
    through = cur.phase.kind === "judging" ? cur.phase.ended.through : through + 1;
    apply({ kind: "runEnded", end: "answered", through, isChild: false, now });
    observe("RunEndedAnswered");
  };

  const endFailed = (shouldAlert: boolean) => {
    const cur = read();
    if (cur.phase.kind !== "running" && cur.phase.kind !== "judging") {
      return;
    }
    now += 50;
    through += 1;
    apply({
      kind: "runEnded",
      end: "failed",
      through,
      isChild: !shouldAlert,
      now,
    });
    if (!shouldAlert && cur.phase.run.byOwner) {
      // Child with byOwner still alerts; ensure spec param matches actual alert scheduling.
      const after = read();
      const alerted = after.phase.kind === "failed" && after.phase.alert.kind === "scheduled";
      observe("RunEndedFailed", [alerted]);
      return;
    }
    observe("RunEndedFailed", [shouldAlert]);
  };

  const endAborted = () => {
    const cur = read();
    if (cur.phase.kind !== "running" && cur.phase.kind !== "judging") {
      return;
    }
    now += 50;
    through += 1;
    apply({ kind: "runEnded", end: "aborted", through, isChild: false, now });
    observe("RunEndedAborted");
  };

  const applyVerdict = (
    kind:
      | "done"
      | "done_closes_open"
      | "open_question"
      | "open_question_alert"
      | "explicit_ask"
      | "explicit_ask_alert",
  ) => {
    const cur = read();
    if (cur.phase.kind !== "judging" || judgeGen !== runGen) {
      return;
    }
    now += 50;
    const isExplicit = kind === "explicit_ask" || kind === "explicit_ask_alert";
    const asks: Array<Ask> = isExplicit
      ? [{ id: "q1", question: "Proceed?", options: [], at: cur.phase.run.at }]
      : [];
    const targetText = directAlerted && !isExplicit ? "Need your decision" : "Answer text";
    const wantsAlert = kind === "open_question_alert" || kind === "explicit_ask_alert";
    const isChild = !wantsAlert && !cur.phase.run.byOwner;
    const verdict =
      kind === "done" || kind === "done_closes_open"
        ? { needsAnswer: false, replies: [], line: "Done" }
        : isExplicit
          ? { needsAnswer: false, replies: [], line: "Proceed?" }
          : wantsAlert
            ? { needsAnswer: true, replies: ["Yes"], line: "Proceed?" }
            : { needsAnswer: true, unsure: true, replies: [], line: "Proceed?" };
    const isStillOpen = kind === "done_closes_open" ? false : undefined;
    apply({
      kind: "verdictApplied",
      runAt: cur.phase.run.at,
      endedThrough: cur.phase.ended.through,
      verdict,
      ...(isStillOpen !== undefined && { isStillOpen }),
      targetText,
      priorAt: cur.phase.run.at,
      hadAsksAtEnd: false,
      currentAsks: asks,
      isChild,
      now,
    });
    const after = read();
    const afterAlert = after.phase.kind === "settled" ? after.phase.alert.kind : "none";
    const effectiveKind =
      kind === "done" || kind === "done_closes_open"
        ? kind
        : isExplicit
          ? afterAlert === "sent"
            ? "explicit_ask_covered"
            : afterAlert === "scheduled"
              ? "explicit_ask_alert"
              : "explicit_ask"
          : afterAlert === "sent"
            ? "open_question_covered"
            : afterAlert === "scheduled"
              ? "open_question_alert"
              : "open_question";
    observe("VerdictApplied", [effectiveKind]);
  };

  const settleQuiet = () => {
    const cur = read();
    if (cur.phase.kind !== "judging" || judgeGen !== runGen) {
      return;
    }
    now += 50;
    const before = cur.phase.carry?.before;
    const carried =
      before === undefined
        ? "none"
        : before.alert.kind === "scheduled"
          ? "scheduled"
          : before.alert.kind === "sent"
            ? before.outcome.needsAnswer
              ? "sent_asks"
              : "sent"
            : before.outcome.needsAnswer
              ? "asks"
              : "none";
    apply({
      kind: "quietSettled",
      runAt: cur.phase.run.at,
      endedThrough: cur.phase.ended.through,
      answer: NO_REPLY,
      currentAsks: [],
    });
    observe("QuietSettled", [carried]);
  };

  const closeWithNote = () => {
    const cur = read();
    if (cur.phase.kind !== "judging" || judgeGen !== runGen) {
      return;
    }
    now += 50;
    apply({
      kind: "quietSettled",
      runAt: cur.phase.run.at,
      endedThrough: cur.phase.ended.through,
      answer: "Tests are still running",
      isMidway: true,
      isStillOpen: false,
      currentAsks: [],
    });
    observe("NoteClosesQuestion");
  };

  const skipAllAsks = () => {
    const cur = read();
    if (
      cur.phase.kind !== "settled" ||
      !cur.phase.outcome.needsAnswer ||
      (cur.phase.alert.kind !== "scheduled" && cur.openQuestion === undefined)
    ) {
      return;
    }
    apply({ kind: "asksSkipped", remainingAsks: [] });
    observe("AsksSkippedAll");
  };

  const deliverAlert = (delivered: boolean) => {
    const cur = read();
    if (
      (cur.phase.kind !== "settled" && cur.phase.kind !== "failed") ||
      cur.phase.alert.kind !== "scheduled"
    ) {
      return;
    }
    now = cur.phase.alert.at + 10;
    apply({
      kind: "alertDelivered",
      through: cur.phase.outcome.through,
      scheduledAt: cur.phase.alert.at,
      delivered,
      now,
    });
    observe("AlertAttempted", [delivered]);
  };

  const staleVerdict = () => {
    const cur = read();
    if (cur.phase.kind === "judging" && judgeGen === runGen) {
      return;
    }
    const { changed } = apply({
      kind: "verdictApplied",
      runAt: 1,
      endedThrough: 999,
      verdict: { needsAnswer: true, replies: ["Yes"], line: "Stale?" },
      targetText: "Stale",
      priorAt: 1,
      hadAsksAtEnd: false,
      currentAsks: [],
      isChild: false,
      now: now + 1,
    });
    expect(changed).toBe(false);
    observe("StaleVerdict");
  };

  return {
    trace,
    read,
    startRun,
    retryResume,
    directAlert,
    replaceAsks,
    requestSelfArchive,
    cancelSelfArchive,
    completeSelfArchive,
    endAnswered,
    endFailed,
    endAborted,
    applyVerdict,
    settleQuiet,
    closeWithNote,
    skipAllAsks,
    deliverAlert,
    staleVerdict,
  };
}

it("conforms to TurnOutcome.tla across settle, quiet wake, retry, self-archive, and stale verdicts", () => {
  const h = createHarness();
  expect(h.read()).toEqual(INITIAL_TURN_STATE);

  // Gen 1: run fails with scheduled alert, then Retry Now resumes as gen 2, asks owner, gets alerted.
  h.startRun(true);
  h.requestSelfArchive();
  h.endFailed(true);
  h.deliverAlert(false);
  h.retryResume();
  h.directAlert();
  h.endAnswered();
  h.applyVerdict("open_question_alert");
  h.staleVerdict();

  // Gen 3: non-owner wake carries open question and ends quietly; self-archive blocked by carried question.
  h.startRun(false);
  h.requestSelfArchive();
  h.endAnswered();
  h.settleQuiet();
  h.skipAllAsks();
  h.staleVerdict();

  assertConforms("TurnOutcome", h.trace);
});

it("conforms to TurnOutcome.tla across self-archive completion and cancellation paths", () => {
  const h = createHarness();
  h.startRun(true);
  h.requestSelfArchive();
  h.endAnswered();
  h.applyVerdict("done");
  h.completeSelfArchive();

  h.startRun(false);
  h.requestSelfArchive();
  h.endAnswered();
  h.applyVerdict("done");
  h.cancelSelfArchive();

  h.startRun(true);
  h.requestSelfArchive();
  h.endAborted();
  h.staleVerdict();

  assertConforms("TurnOutcome", h.trace);
});

it("conforms to TurnOutcome.tla under generated interleavings", async () => {
  const action = fc.oneof(
    fc.record({ kind: fc.constant("start"), byOwner: fc.boolean() }),
    fc.constant({ kind: "retry" as const }),
    fc.constant({ kind: "directAlert" as const }),
    fc.constant({ kind: "replaceAsks" as const }),
    fc.constant({ kind: "reqArchive" as const }),
    fc.constant({ kind: "cancelArchive" as const }),
    fc.constant({ kind: "doneArchive" as const }),
    fc.constant({ kind: "answered" as const }),
    fc.record({ kind: fc.constant("failed"), alert: fc.boolean() }),
    fc.constant({ kind: "aborted" as const }),
    fc.record({
      kind: fc.constant("verdict"),
      verdict: fc.constantFrom(
        "done" as const,
        "done_closes_open" as const,
        "open_question" as const,
        "open_question_alert" as const,
        "explicit_ask" as const,
        "explicit_ask_alert" as const,
      ),
    }),
    fc.constant({ kind: "quiet" as const }),
    fc.constant({ kind: "closingNote" as const }),
    fc.constant({ kind: "skipAsks" as const }),
    fc.record({ kind: fc.constant("deliver"), ok: fc.boolean() }),
    fc.constant({ kind: "stale" as const }),
  );

  await fc.assert(
    fc.property(fc.array(action, { minLength: 1, maxLength: 30 }), (steps) => {
      const h = createHarness();
      for (const step of steps) {
        switch (step.kind) {
          case "start":
            h.startRun(step.byOwner);
            break;
          case "retry":
            h.retryResume();
            break;
          case "directAlert":
            h.directAlert();
            break;
          case "replaceAsks":
            h.replaceAsks();
            break;
          case "reqArchive":
            h.requestSelfArchive();
            break;
          case "cancelArchive":
            h.cancelSelfArchive();
            break;
          case "doneArchive":
            h.completeSelfArchive();
            break;
          case "answered":
            h.endAnswered();
            break;
          case "failed":
            h.endFailed(step.alert);
            break;
          case "aborted":
            h.endAborted();
            break;
          case "verdict":
            h.applyVerdict(step.verdict);
            break;
          case "quiet":
            h.settleQuiet();
            break;
          case "closingNote":
            h.closeWithNote();
            break;
          case "skipAsks":
            h.skipAllAsks();
            break;
          case "deliver":
            h.deliverAlert(step.ok);
            break;
          case "stale":
            h.staleVerdict();
            break;
        }
      }
      if (h.trace.length > 0) {
        assertConforms("TurnOutcome", h.trace);
      }
    }),
  );
});
