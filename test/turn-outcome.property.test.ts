import { expect, it } from "vite-plus/test";
import type { Ask } from "../src/asks.ts";
import { Judging, NO_REPLY } from "../src/outcome.ts";
import type { Asked, OpenQuestion, Outcome } from "../src/outcome.ts";
import {
  activeRunOf,
  INITIAL_TURN_STATE,
  needsSelfArchive,
  readTurnState,
  reportProjectionOf,
  scheduledAlertOf,
  settledOutcomeOf,
  transitionTurn,
  writeTurnState,
} from "../src/turn-outcome.ts";
import type { TurnEvent, TurnState } from "../src/turn-outcome.ts";
import { fc } from "./property.ts";

function memoryKv() {
  const map = new Map<string, unknown>();
  return {
    map,
    kv: {
      get: <T>(key: string) =>
        // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- As with SyncKvStorage, the caller names what is stored.
        map.get(key) as T | undefined,
      put: (key: string, value: unknown) => {
        map.set(key, structuredClone(value));
      },
      delete: (key: string) => map.delete(key),
    },
  };
}

it("never resurrects an older failed run via retryResumed once a later run settles or aborts", async () => {
  await fc.assert(
    fc.property(fc.boolean(), (abortSecond) => {
      let state: TurnState = INITIAL_TURN_STATE;
      state = transitionTurn(state, {
        kind: "runStarted",
        text: "First task",
        owed: true,
        byOwner: true,
        at: 10,
      }).state;
      state = transitionTurn(state, {
        kind: "runEnded",
        end: "failed",
        through: 1,
        isChild: false,
        now: 20,
      }).state;
      expect(state.phase.kind).toBe("failed");

      state = transitionTurn(state, {
        kind: "runStarted",
        text: "Second task",
        owed: true,
        byOwner: true,
        at: 30,
      }).state;
      if (abortSecond) {
        state = transitionTurn(state, {
          kind: "runEnded",
          end: "aborted",
          through: 2,
          isChild: false,
          now: 40,
        }).state;
        expect(state.phase.kind).toBe("idle");
      } else {
        state = transitionTurn(state, {
          kind: "runEnded",
          end: "answered",
          through: 2,
          isChild: false,
          now: 40,
        }).state;
        state = transitionTurn(state, {
          kind: "verdictApplied",
          runAt: 30,
          endedThrough: 2,
          verdict: { needsAnswer: false, replies: [], line: "All done" },
          targetText: "All done",
          priorAt: 30,
          hadAsksAtEnd: false,
          currentAsks: [],
          isChild: false,
          now: 50,
        }).state;
        expect(state.phase.kind).toBe("settled");
      }

      const retried = transitionTurn(state, { kind: "retryResumed", at: 60 });
      expect(retried.state).toBe(state);
      expect(retried.effects).toEqual([]);
      expect(activeRunOf(retried.state)).toBeUndefined();
    }),
  );
});

it("computes alert scheduling before overlaying prior openQuestion so old questions do not re-alert", async () => {
  await fc.assert(
    fc.property(fc.boolean(), (closesOpen) => {
      const open: OpenQuestion = { line: "Pick a region?", replies: ["EU", "US"] };
      let state: TurnState = { phase: { kind: "idle" }, openQuestion: open };
      state = transitionTurn(state, {
        kind: "runStarted",
        text: "Status update",
        owed: true,
        byOwner: false,
        source: "webhook",
        at: 100,
      }).state;
      state = transitionTurn(state, {
        kind: "runEnded",
        end: "answered",
        through: 5,
        isChild: false,
        now: 110,
      }).state;
      const settled = transitionTurn(state, {
        kind: "verdictApplied",
        runAt: 100,
        endedThrough: 5,
        verdict: { needsAnswer: false, replies: [], line: "Build green" },
        isStillOpen: !closesOpen,
        targetText: "Build green",
        priorAt: 100,
        hadAsksAtEnd: false,
        currentAsks: [],
        isChild: false,
        now: 120,
      }).state;

      expect(settled.phase.kind).toBe("settled");
      if (settled.phase.kind !== "settled") {
        return;
      }
      // No new alert is scheduled for a non-asking update even when the prior question stays visible.
      expect(settled.phase.alert).toEqual({ kind: "none" });
      if (closesOpen) {
        expect(settled.openQuestion).toBeUndefined();
        expect(settled.phase.outcome.needsAnswer).toBe(false);
        expect(settled.phase.outcome.line).toBe("Build green");
      } else {
        expect(settled.openQuestion).toEqual(open);
        expect(settled.phase.outcome.needsAnswer).toBe(true);
        expect(settled.phase.outcome.line).toBe(open.line);
        expect(settled.phase.outcome.replies).toEqual(open.replies);
      }
    }),
  );
});

it("quiet wakes preserve scheduled alerts, keep quietSince anchored, and block selfArchivePending while alert is scheduled", async () => {
  await fc.assert(
    fc.property(
      fc.boolean(),
      fc.array(fc.constantFrom(NO_REPLY, "👍"), { minLength: 1, maxLength: 6 }),
      (fromFailed, answers) => {
        let state: TurnState = transitionTurn(INITIAL_TURN_STATE, {
          kind: "runStarted",
          text: "Do work",
          owed: true,
          byOwner: true,
          at: 10,
        }).state;
        if (fromFailed) {
          state = transitionTurn(state, {
            kind: "runEnded",
            end: "failed",
            through: 2,
            isChild: false,
            now: 20,
          }).state;
        } else {
          state = transitionTurn(state, {
            kind: "runEnded",
            end: "answered",
            through: 2,
            isChild: false,
            now: 20,
          }).state;
          state = transitionTurn(state, {
            kind: "verdictApplied",
            runAt: 10,
            endedThrough: 2,
            verdict: { needsAnswer: true, replies: ["Yes"], line: "Ship it?" },
            targetText: "Ship it?",
            priorAt: 10,
            hadAsksAtEnd: false,
            currentAsks: [],
            isChild: false,
            now: 25,
          }).state;
        }
        const initialAlert = scheduledAlertOf(state);
        expect(initialAlert).toBeDefined();

        let now = 100;
        let through = 2;
        for (const answer of answers) {
          now += 50;
          through += 1;
          state = transitionTurn(state, {
            kind: "runStarted",
            text: "Wake",
            owed: true,
            byOwner: false,
            source: "schedule",
            at: now,
          }).state;
          state = transitionTurn(state, { kind: "selfArchiveRequested" }).state;
          state = transitionTurn(state, {
            kind: "runEnded",
            end: "answered",
            through,
            isChild: false,
            now: now + 10,
          }).state;
          state = transitionTurn(state, {
            kind: "quietSettled",
            runAt: now,
            endedThrough: through,
            answer,
            currentAsks: [],
          }).state;
          expect(settledOutcomeOf(state)?.quietSince).toBe(2);
          expect(scheduledAlertOf(state)?.at).toBe(initialAlert?.at);
          expect(needsSelfArchive(state)).toBe(false);
        }
      },
    ),
  );
});

const step = (state: TurnState, event: Parameters<typeof transitionTurn>[1]) =>
  transitionTurn(state, event).state;

it("keeps what stood before a burst of quiet wakes, each starting while the last is judged", () => {
  const ends = (state: TurnState, through: number, quiet?: string) =>
    step(state, {
      kind: "runEnded",
      end: "answered",
      through,
      isChild: false,
      now: through * 10,
      ...(quiet !== undefined && { quiet }),
    });
  const wakes = (state: TurnState, at: number, byOwner = false) =>
    step(state, { kind: "runStarted", text: "", owed: true, byOwner, source: "webhook", at });
  const unjudged = ends(wakes(INITIAL_TURN_STATE, 10, true), 2);
  const settled = step(unjudged, {
    kind: "verdictApplied",
    runAt: 10,
    endedThrough: 2,
    verdict: { needsAnswer: true, replies: [], line: "Ship it?" },
    targetText: "Ship it?",
    priorAt: 10,
    hadAsksAtEnd: false,
    currentAsks: [],
    isChild: false,
    now: 25,
  });
  for (const from of [settled, unjudged]) {
    const once = ends(wakes(from, 30), 4, NO_REPLY);
    const twice = ends(wakes(once, 50), 6, NO_REPLY);
    expect("carry" in twice.phase && twice.phase.carry).toEqual(
      "carry" in once.phase && once.phase.carry,
    );
    expect(reportProjectionOf(twice).outcome).toMatchObject({ quietSince: 2, owed: true });
  }
});

it("rejects stale verdicts, stale quiet settlements, and stale alert delivery confirmations", () => {
  let state: TurnState = transitionTurn(INITIAL_TURN_STATE, {
    kind: "runStarted",
    text: "Run 1",
    owed: true,
    byOwner: true,
    at: 10,
  }).state;
  state = transitionTurn(state, {
    kind: "runEnded",
    end: "answered",
    through: 3,
    isChild: false,
    now: 20,
  }).state;

  // Superseded by Run 2
  const run2 = transitionTurn(state, {
    kind: "runStarted",
    text: "Run 2",
    owed: true,
    byOwner: true,
    at: 30,
  });
  expect(run2.effects).toEqual([{ kind: "cancelJudging" }]);
  state = run2.state;

  // Late verdict for Run 1 is ignored
  expect(
    transitionTurn(state, {
      kind: "verdictApplied",
      runAt: 10,
      endedThrough: 3,
      verdict: { needsAnswer: false, replies: [], line: "Old" },
      targetText: "Old",
      priorAt: 10,
      hadAsksAtEnd: false,
      currentAsks: [],
      isChild: false,
      now: 40,
    }).state,
  ).toBe(state);

  // Run 2 enters judging; late quiet for Run 1 is ignored
  state = transitionTurn(state, {
    kind: "runEnded",
    end: "answered",
    through: 4,
    isChild: false,
    now: 50,
  }).state;
  expect(
    transitionTurn(state, {
      kind: "quietSettled",
      runAt: 10,
      endedThrough: 3,
      answer: NO_REPLY,
      currentAsks: [],
    }).state,
  ).toBe(state);

  // Settle Run 2 with scheduled alert, then test stale alertDelivered CAS
  state = transitionTurn(state, {
    kind: "verdictApplied",
    runAt: 30,
    endedThrough: 4,
    verdict: { needsAnswer: true, replies: ["Yes"], line: "Go?" },
    targetText: "Go?",
    priorAt: 30,
    hadAsksAtEnd: false,
    currentAsks: [],
    isChild: false,
    now: 60,
  }).state;
  const due = scheduledAlertOf(state);
  expect(due).toBeDefined();
  expect(
    transitionTurn(state, {
      kind: "alertDelivered",
      through: 4,
      scheduledAt: (due?.at ?? 0) + 1,
      delivered: true,
      now: 70,
    }).state,
  ).toBe(state);
});

const legacyOutcome = (withAlert: boolean, withLine: boolean): Outcome => ({
  at: 100,
  through: 7,
  owed: true,
  needsAnswer: withLine,
  replies: withLine ? ["Yes"] : [],
  ...(withLine && { line: "Continue?" }),
  ...(withAlert && { tellAt: 20_000, tellTries: 2 }),
});

it("lazily migrates all legacy 5-key Durable Object layouts and cleans them up atomically on write", async () => {
  await fc.assert(
    fc.property(
      fc.constantFrom("idle", "running", "judging", "settled", "failed"),
      fc.boolean(),
      fc.boolean(),
      fc.boolean(),
      (shape, hasQuestion, hasAlert, hasArchive) => {
        const { kv, map } = memoryKv();
        const openQuestion: OpenQuestion = { line: "Which branch?", replies: ["main"] };
        const asked: Asked = {
          text: "Check CI",
          at: 50,
          owed: true,
          byOwner: true,
          source: "user",
          ...(shape === "judging" && { ended: { at: 60, through: 5 } }),
        };
        if (hasQuestion) {
          kv.put("question", openQuestion);
        }
        if (hasArchive && shape !== "failed") {
          kv.put("archiveOnceDone", true);
        }
        if (shape === "running" || shape === "judging") {
          kv.put("asked", asked);
        } else if (shape === "settled") {
          kv.put("outcome", legacyOutcome(hasAlert, true));
          // Even a leaked legacy failedAsked does not turn a settled run into failed.
          kv.put("failedAsked", asked);
        } else if (shape === "failed") {
          kv.put("outcome", legacyOutcome(hasAlert, false));
          kv.put("failedAsked", asked);
        }

        const migrated = readTurnState(kv);
        expect(migrated.phase.kind).toBe(shape);
        expect(migrated.openQuestion).toEqual(hasQuestion ? openQuestion : undefined);
        if (shape === "settled" || shape === "failed") {
          expect(migrated.phase.kind === shape && migrated.phase.alert).toEqual(
            hasAlert ? { kind: "scheduled", at: 20_000, tries: 2 } : { kind: "none" },
          );
          expect(reportProjectionOf(migrated).ended?.through).toBe(7);
        }
        if (shape === "settled") {
          expect(needsSelfArchive(migrated)).toBe(hasArchive);
        }

        writeTurnState(kv, migrated);
        expect(readTurnState(kv)).toEqual(migrated);
        for (const legacy of ["asked", "failedAsked", "outcome", "question", "archiveOnceDone"]) {
          expect(map.has(legacy)).toBe(false);
        }
      },
    ),
  );
});

it("Judging.cancel() aborts the in-flight judge signal and suppresses done()", async () => {
  const judging = new Judging();
  let aborted = false;
  let doneCalled = false;
  const gate = Promise.withResolvers<void>();
  const started = judging.start(
    1,
    (signal) => {
      signal.addEventListener("abort", () => {
        aborted = true;
      });
      return gate.promise;
    },
    () => {
      doneCalled = true;
    },
  );
  expect(started).toBe(true);
  judging.cancel();
  expect(aborted).toBe(true);
  gate.resolve();
  await Promise.resolve();
  expect(doneCalled).toBe(false);
});

it("asksSkipped updates remaining ask preview or clears alert and openQuestion when empty", () => {
  const askA: Ask = { id: "a", question: "First?", options: [], at: 10 };
  const askB: Ask = { id: "b", question: "Second?", options: [], at: 10 };
  const open: OpenQuestion = { line: "Old?", replies: [] };
  const settled: TurnState = {
    openQuestion: open,
    phase: {
      kind: "settled",
      outcome: {
        at: 20,
        through: 4,
        owed: true,
        needsAnswer: true,
        replies: [],
        line: "2 questions: First?",
      },
      alert: { kind: "scheduled", at: 5000, tries: 1 },
      selfArchivePending: false,
    },
  };

  const partial = transitionTurn(settled, { kind: "asksSkipped", remainingAsks: [askB] }).state;
  expect(partial.phase.kind).toBe("settled");
  if (partial.phase.kind === "settled") {
    expect(partial.phase.outcome.line).toBe(askB.question);
    expect(partial.phase.alert).toEqual({ kind: "scheduled", at: 5000, tries: 1 });
  }
  expect(partial.openQuestion).toEqual(open);

  const empty = transitionTurn(partial, { kind: "asksSkipped", remainingAsks: [] }).state;
  expect(empty.phase.kind).toBe("settled");
  if (empty.phase.kind === "settled") {
    expect(empty.phase.outcome.needsAnswer).toBe(false);
    expect(empty.phase.alert).toEqual({ kind: "none" });
  }
  expect(empty.openQuestion).toBeUndefined();
  expect(askA.id).toBe("a");
});

it("clears suggested replies for non-owed runs and applies repliesSuggested only to matching open settled runs", () => {
  let state: TurnState = transitionTurn(INITIAL_TURN_STATE, {
    kind: "runStarted",
    text: "Child task",
    owed: false,
    byOwner: false,
    source: "agent",
    at: 10,
  }).state;
  state = transitionTurn(state, {
    kind: "runEnded",
    end: "answered",
    through: 2,
    isChild: true,
    now: 20,
  }).state;
  state = transitionTurn(state, {
    kind: "verdictApplied",
    runAt: 10,
    endedThrough: 2,
    verdict: { needsAnswer: true, replies: ["Yes", "No"], line: "Proceed?" },
    targetText: "Proceed?",
    priorAt: 10,
    hadAsksAtEnd: false,
    currentAsks: [],
    isChild: true,
    now: 30,
  }).state;
  expect(settledOutcomeOf(state)?.replies).toEqual([]);
  expect(
    transitionTurn(state, {
      kind: "repliesSuggested",
      through: 2,
      replies: ["Continue"],
      hasAsks: false,
    }).state,
  ).toBe(state);

  let owned: TurnState = transitionTurn(INITIAL_TURN_STATE, {
    kind: "runStarted",
    text: "Owner task",
    owed: true,
    byOwner: true,
    source: "user",
    at: 40,
  }).state;
  owned = transitionTurn(owned, {
    kind: "runEnded",
    end: "answered",
    through: 5,
    isChild: false,
    now: 50,
  }).state;
  owned = transitionTurn(owned, {
    kind: "verdictApplied",
    runAt: 40,
    endedThrough: 5,
    verdict: { needsAnswer: false, replies: [], line: "Done" },
    targetText: "Done",
    priorAt: 40,
    hadAsksAtEnd: false,
    currentAsks: [],
    isChild: false,
    now: 60,
  }).state;
  expect(
    transitionTurn(owned, {
      kind: "repliesSuggested",
      through: 4,
      replies: ["Stale"],
      hasAsks: false,
    }).state,
  ).toBe(owned);
  expect(
    transitionTurn(owned, {
      kind: "repliesSuggested",
      through: 5,
      replies: ["Blocked by asks"],
      hasAsks: true,
    }).state,
  ).toBe(owned);
  const suggested = transitionTurn(owned, {
    kind: "repliesSuggested",
    through: 5,
    replies: ["Ship it", "Check logs"],
    hasAsks: false,
  }).state;
  expect(settledOutcomeOf(suggested)?.replies).toEqual(["Ship it", "Check logs"]);
  expect(
    transitionTurn(suggested, {
      kind: "repliesSuggested",
      through: 5,
      replies: ["Duplicate"],
      hasAsks: false,
    }).state,
  ).toBe(suggested);
});

const endedFrom = (from: TurnState, at: number, through: number, byOwner: boolean) =>
  [
    {
      kind: "runStarted",
      text: "Research the towns",
      owed: byOwner,
      byOwner,
      source: byOwner ? "user" : "child_result",
      at,
    } as const,
    { kind: "runEnded", end: "answered", through, isChild: false, now: at + 1 } as const,
  ].reduce<TurnState>((state, event) => transitionTurn(state, event).state, from);

it("holds suggested replies while helpers work, across quiet wakes, until some are written or none fit", () => {
  const answered = transitionTurn(endedFrom(INITIAL_TURN_STATE, 10, 5, true), {
    kind: "verdictApplied",
    runAt: 10,
    endedThrough: 5,
    verdict: { needsAnswer: false, replies: [], line: "Two helpers are on it" },
    targetText: "Two helpers are on it",
    priorAt: 10,
    hadAsksAtEnd: false,
    currentAsks: [],
    isChild: false,
    now: 12,
  }).state;
  expect(transitionTurn(answered, { kind: "repliesHeld", through: 4 }).state).toBe(answered);
  const held = transitionTurn(answered, { kind: "repliesHeld", through: 5 }).state;
  expect(settledOutcomeOf(held)).toMatchObject({ replies: [], repliesHeld: true });
  const quiet = transitionTurn(endedFrom(held, 20, 9, false), {
    kind: "quietSettled",
    runAt: 20,
    endedThrough: 9,
    answer: "NO_REPLY",
    currentAsks: [],
  }).state;
  expect(settledOutcomeOf(quiet)).toMatchObject({ through: 9, replies: [], repliesHeld: true });
  for (const replies of [["Compare the two"], []]) {
    const said = transitionTurn(quiet, {
      kind: "repliesSuggested",
      through: 9,
      replies,
      hasAsks: false,
    }).state;
    expect(settledOutcomeOf(said)?.replies).toEqual(replies);
    expect(settledOutcomeOf(said)?.repliesHeld).toBeUndefined();
  }
  expect(settledOutcomeOf(endedFrom(held, 30, 12, true))).toBeUndefined();
});

const after = (state: TurnState, events: ReadonlyArray<TurnEvent>): TurnState =>
  events.reduce((now, event) => transitionTurn(now, event).state, state);

const isOwed = (state: TurnState): boolean => reportProjectionOf(state).owed === true;

type Said = "report" | "note" | "nothing";

it("has a note on the way change nothing that is unread until nothing wakes the agent any more, and then is news", async () => {
  await fc.assert(
    fc.property(
      fc.array(
        fc.record({
          said: fc.constantFrom<Said>("report", "note", "nothing"),
          goesOn: fc.boolean(),
          byOwner: fc.boolean(),
        }),
        { minLength: 1, maxLength: 8 },
      ),
      fc.boolean(),
      (runs, endsUnheard) => {
        let state: TurnState = INITIAL_TURN_STATE;
        let at = 0;
        let isNoteHeld = false;
        let unread: number | undefined;
        for (const { said, goesOn, byOwner } of runs) {
          at += 10;
          if (byOwner) {
            unread = undefined;
            isNoteHeld = false;
          }
          state = after(state, [
            { kind: "runStarted", text: "", owed: true, byOwner, at },
            {
              kind: "runEnded",
              end: "answered",
              through: at,
              ...(said === "nothing" && { quiet: NO_REPLY }),
              goesOn,
              isChild: false,
              now: at + 1,
            },
          ]);
          if (said !== "nothing" && goesOn) {
            expect(reportProjectionOf(state)).toEqual({});
          }
          const isNote = said === "note" && goesOn;
          const ended = { runAt: at, endedThrough: at, currentAsks: [] };
          state = after(state, [
            said === "nothing" || isNote
              ? { kind: "quietSettled", ...ended, answer: said, isMidway: isNote }
              : {
                  kind: "verdictApplied",
                  ...ended,
                  verdict: { needsAnswer: false, replies: [] },
                  targetText: "Done",
                  priorAt: at,
                  hadAsksAtEnd: false,
                  isChild: false,
                  now: at + 2,
                },
          ]);
          isNoteHeld = said === "report" || said === "note" ? isNote : isNoteHeld;
          if (said !== "nothing" && !isNote) {
            unread = at;
          } else if (isNoteHeld && !goesOn) {
            isNoteHeld = false;
            unread = at;
          }
          const { outcome } = reportProjectionOf(state);
          expect(isOwed(state)).toBe(unread !== undefined);
          expect(outcome?.isMidway === true).toBe(isNoteHeld);
          if (unread !== undefined) {
            expect(outcome?.quietSince ?? outcome?.through).toBe(unread);
          }
        }
        if (endsUnheard) {
          const over = transitionTurn(state, { kind: "waitEnded" }).state;
          if (isNoteHeld) {
            expect(reportProjectionOf(over)).toMatchObject({ owed: true, ended: { through: at } });
            expect(settledOutcomeOf(over)?.quietSince).toBeUndefined();
            expect(settledOutcomeOf(over)?.isMidway).toBeUndefined();
          } else {
            expect(over).toBe(state);
          }
        }
      },
    ),
  );
});

it("keeps an open question and its alert through a note on the way, unless the note settles it", () => {
  const asks = after(endedFrom(INITIAL_TURN_STATE, 10, 5, true), [
    {
      kind: "verdictApplied",
      runAt: 10,
      endedThrough: 5,
      verdict: { needsAnswer: true, replies: ["Yes", "No"], line: "Asks whether to merge" },
      targetText: "Shall I merge?",
      priorAt: 10,
      hadAsksAtEnd: false,
      currentAsks: [],
      isChild: false,
      now: 12,
    },
  ]);
  const alert = scheduledAlertOf(asks);
  expect(alert).toBeDefined();
  const woken = after(asks, [
    { kind: "runStarted", text: "", owed: true, byOwner: false, at: 20 },
    { kind: "runEnded", end: "answered", through: 9, goesOn: true, isChild: false, now: 21 },
  ]);
  const note = (isStillOpen: boolean) =>
    transitionTurn(woken, {
      kind: "quietSettled",
      runAt: 20,
      endedThrough: 9,
      answer: "Tests are still running",
      isMidway: true,
      isStillOpen,
      currentAsks: [],
    }).state;
  expect(settledOutcomeOf(note(true))).toMatchObject({ needsAnswer: true, replies: ["Yes", "No"] });
  expect(scheduledAlertOf(note(true))?.at).toBe(alert?.at);
  expect(settledOutcomeOf(note(false))).toMatchObject({ needsAnswer: false, replies: [] });
  expect(note(false).openQuestion).toBeUndefined();
});
