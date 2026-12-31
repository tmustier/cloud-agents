import type { Observation } from "everystate";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import {
  advanceWatched,
  decideWatchdogAction,
  evaluateWatchdogCheck,
  transitionAfterCheck,
  Watchdog,
  WATCHDOG_TIMING,
  watchdogStatusOf,
} from "../src/watchdog.ts";
import type { RunningCall, Watchable, Watched } from "../src/watchdog.ts";
import { assertConforms } from "./conform.ts";
import { fc } from "./property.ts";

const MINUTE = 60_000;
const BASE_NOW = 1_000_000_000;
type Entry = Watchable<number>["entriesFrom"] extends (min: number) => AsyncIterable<infer One>
  ? One
  : never;

function entryId(n: number): Entry["id"] {
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- pi-durable exports no EntryId parser.
  return n as Entry["id"];
}

function initialWatched(anchor: number, now: number): Watched {
  return {
    anchor,
    through: anchor,
    startedAt: now,
    checkedAt: now,
    callsSinceCheck: 0,
    nudges: 0,
    interrupted: false,
    actedAt: 0,
  };
}

function createConformanceHarness() {
  const now = BASE_NOW;
  let runner: "dormant" | "watching" | "checking" = "dormant";
  let anchor = 1;
  let watched = initialWatched(anchor, now);
  let hungBlocking = false;
  let checkAnchor = 0;
  let checkMayNudge = false;
  let checkObservedHung = false;
  const trace: Array<Observation> = [];

  const isCooling = () => watched.actedAt > 0 && now - watched.actedAt < WATCHDOG_TIMING.cooldownMs;

  const snapshot = () => ({
    runner,
    anchor,
    nudges: watched.nudges,
    interrupted: watched.interrupted,
    cooling: isCooling(),
    runMature: now - watched.startedAt >= WATCHDOG_TIMING.minRunMs,
    callsReady: watched.callsSinceCheck >= 3,
    intervalDue: now - watched.checkedAt >= WATCHDOG_TIMING.checkIntervalMs,
    hungBlocking,
    checkAnchor,
    checkMayNudge,
    checkObservedHung,
  });

  const observe = (action: string, params?: Array<unknown>) => {
    trace.push({
      action,
      ...(params !== undefined && params.length > 0 && { params }),
      state: snapshot(),
    });
  };

  const startWatching = () => {
    if (runner !== "dormant") {
      return;
    }
    runner = "watching";
    observe("StartWatching");
  };

  const stopWatching = () => {
    if (runner === "dormant") {
      return;
    }
    if (runner === "checking") {
      watched = transitionAfterCheck(watched, "aborted", now);
    }
    runner = "dormant";
    checkAnchor = 0;
    checkMayNudge = false;
    checkObservedHung = false;
    observe("StopWatching");
  };

  const newMessage = () => {
    if (anchor >= 2) {
      return;
    }
    anchor += 1;
    watched = advanceWatched(
      watched,
      1,
      [
        {
          id: entryId(anchor),
          kind: "cloud.message",
          data: { source: "user" },
          model: [],
        },
      ],
      now,
    );
    observe("NewMessage");
  };

  const tickProgress = (
    event: "mature" | "calls" | "interval" | "cooldownExpired" | "hungAppears" | "hungClears",
  ) => {
    switch (event) {
      case "mature": {
        if (now - watched.startedAt >= WATCHDOG_TIMING.minRunMs) {
          return;
        }
        watched = { ...watched, startedAt: now - WATCHDOG_TIMING.minRunMs };
        break;
      }
      case "calls": {
        if (watched.callsSinceCheck >= 3) {
          return;
        }
        watched = { ...watched, callsSinceCheck: 3 };
        break;
      }
      case "interval": {
        if (now - watched.checkedAt >= WATCHDOG_TIMING.checkIntervalMs) {
          return;
        }
        watched = { ...watched, checkedAt: now - WATCHDOG_TIMING.checkIntervalMs };
        break;
      }
      case "cooldownExpired": {
        if (!isCooling()) {
          return;
        }
        watched = { ...watched, actedAt: now - WATCHDOG_TIMING.cooldownMs };
        break;
      }
      case "hungAppears": {
        if (hungBlocking) {
          return;
        }
        hungBlocking = true;
        break;
      }
      case "hungClears": {
        if (!hungBlocking) {
          return;
        }
        hungBlocking = false;
        break;
      }
    }
    observe("TickProgress", [event]);
  };

  const startCheck = () => {
    if (runner !== "watching") {
      return;
    }
    const plan = evaluateWatchdogCheck(watched, hungBlocking ? [1] : [], now, WATCHDOG_TIMING);
    if (plan.kind !== "check") {
      return;
    }
    runner = "checking";
    checkAnchor = watched.anchor;
    checkMayNudge = plan.mayNudge;
    checkObservedHung = plan.observed.length > 0;
    observe("StartCheck");
  };

  const checkFailed = () => {
    if (runner !== "checking") {
      return;
    }
    if (watched.anchor === checkAnchor) {
      watched = transitionAfterCheck(watched, "failed", now);
    }
    runner = "watching";
    checkAnchor = 0;
    checkMayNudge = false;
    checkObservedHung = false;
    observe("CheckFailed");
  };

  const checkCompleted = (verdict: "ok" | "stuck" | "hung") => {
    if (runner !== "checking") {
      return;
    }
    if (watched.anchor === checkAnchor) {
      watched = transitionAfterCheck(watched, "completed", now);
      if (verdict !== "ok") {
        const stillBlocking = checkObservedHung && hungBlocking ? [1] : [];
        const decision = decideWatchdogAction(
          watched,
          { kind: verdict, reason: verdict === "hung" ? "hung" : "loop" },
          checkAnchor,
          checkMayNudge,
          stillBlocking,
          now,
          WATCHDOG_TIMING,
        );
        if (decision.kind === "interrupt") {
          watched = decision.next;
          hungBlocking = false;
        } else if (decision.kind === "nudge") {
          watched = decision.next;
        }
      }
    }
    runner = "watching";
    checkAnchor = 0;
    checkMayNudge = false;
    checkObservedHung = false;
    observe("CheckCompleted", [verdict]);
  };

  return {
    trace,
    startWatching,
    stopWatching,
    newMessage,
    tickProgress,
    startCheck,
    checkFailed,
    checkCompleted,
  };
}

describe("WatchdogLifecycle conformance", () => {
  it("conforms to WatchdogLifecycle.tla across cooldown gating, hung priority, error backoff, abort, and stale anchors", () => {
    const h = createConformanceHarness();

    h.startWatching();
    h.tickProgress("mature");
    h.tickProgress("calls");
    h.tickProgress("interval");
    // Observer fails: backs off interval without dropping callsReady.
    h.startCheck();
    h.checkFailed();

    // Retry succeeds with STUCK -> nudge #1, enters cooldown.
    h.tickProgress("interval");
    h.startCheck();
    h.checkCompleted("stuck");

    // During cooldown, a hung tool STILL triggers an interrupt check.
    h.tickProgress("hungAppears");
    h.tickProgress("interval");
    h.startCheck();
    h.checkCompleted("hung");

    // Cooldown expires, nudge #2 fires, then an abort during check leaves counters intact.
    h.tickProgress("cooldownExpired");
    h.tickProgress("calls");
    h.tickProgress("interval");
    h.startCheck();
    h.stopWatching();

    // Resume and deliver nudge #2, then new message starts anchor 2 while check in flight.
    h.startWatching();
    h.startCheck();
    h.newMessage();
    h.checkCompleted("stuck");

    assertConforms("WatchdogLifecycle", h.trace);
    expect(h.trace.length).toBeGreaterThan(15);
  });

  it("conforms to WatchdogLifecycle.tla under generated interleavings", async () => {
    const stepArb = fc.constantFrom(
      "startWatching" as const,
      "stopWatching" as const,
      "newMessage" as const,
      "mature" as const,
      "calls" as const,
      "interval" as const,
      "cooldownExpired" as const,
      "hungAppears" as const,
      "hungClears" as const,
      "startCheck" as const,
      "checkFailed" as const,
      "ok" as const,
      "stuck" as const,
      "hung" as const,
    );

    await fc.assert(
      fc.property(fc.array(stepArb, { minLength: 1, maxLength: 35 }), (steps) => {
        const h = createConformanceHarness();
        for (const step of steps) {
          switch (step) {
            case "startWatching":
              h.startWatching();
              break;
            case "stopWatching":
              h.stopWatching();
              break;
            case "newMessage":
              h.newMessage();
              break;
            case "mature":
            case "calls":
            case "interval":
            case "cooldownExpired":
            case "hungAppears":
            case "hungClears":
              h.tickProgress(step);
              break;
            case "startCheck":
              h.startCheck();
              break;
            case "checkFailed":
              h.checkFailed();
              break;
            case "ok":
            case "stuck":
            case "hung":
              h.checkCompleted(step);
              break;
          }
        }
        if (h.trace.length > 0) {
          assertConforms("WatchdogLifecycle", h.trace);
        }
      }),
    );
  });
});

describe("Watchdog regression and unit properties", () => {
  beforeEach(() => void vi.useFakeTimers({ now: BASE_NOW }));
  afterEach(() => void vi.useRealTimers());

  it("does not spend observer LLM calls during nudge cooldown when no tool is hung", async () => {
    let kept: Watched | undefined;
    let asked = 0;
    const running: Array<RunningCall<number>> = [];
    const entries: Array<Entry> = [{ id: entryId(0), kind: "cloud.message" }];
    const addCalls = (count: number) => {
      for (let i = 0; i < count; i++) {
        entries.push({
          id: entryId(entries.length),
          kind: "pi.tool-result",
          model: [
            {
              role: "toolResult",
              toolCallId: `c-${entries.length}`,
              toolName: "bash",
              content: [{ type: "text", text: "ok" }],
              isError: false,
              timestamp: 0,
            },
          ],
        });
      }
    };
    const watchable: Watchable<number> = {
      kept: { get: () => kept, put: (w) => (kept = w) },
      work: async () => ({ first: 0, running, partial: "" }),
      async *entriesFrom(min) {
        yield* entries.slice(min);
      },
      async *entriesBack() {
        yield* entries.toReversed();
      },
      ask: async () => {
        asked += 1;
        return "STUCK: looping";
      },
      note: async () => true,
      stop: async () => {},
      onError: (err) => {
        throw err;
      },
    };
    const dog = new Watchdog(watchable);
    addCalls(5);
    dog.watch(true);
    expect(dog.phase).toEqual({ kind: "watching" });

    // First nudge after 16 minutes.
    await vi.advanceTimersByTimeAsync(16 * MINUTE);
    expect(asked).toBe(1);
    expect(kept?.nudges).toBe(1);
    expect(watchdogStatusOf(kept!, Date.now())).toBe("cooling");

    // 5 more calls and 6 minutes later (still inside 10-min cooldown): must NOT call observer!
    addCalls(5);
    await vi.advanceTimersByTimeAsync(6 * MINUTE);
    expect(asked).toBe(1);
    expect(kept?.callsSinceCheck).toBe(5);

    // Once cooldown ends (4+ more minutes), observer runs and issues nudge #2.
    await vi.advanceTimersByTimeAsync(5 * MINUTE);
    expect(asked).toBe(2);
    expect(kept?.nudges).toBe(2);

    dog.watch(false);
    expect(dog.phase).toEqual({ kind: "dormant" });
  });

  it("preserves callsSinceCheck on failed or aborted observer checks and ignores HUNG when the tool returned", async () => {
    let kept: Watched | undefined = {
      anchor: 1,
      through: 5,
      startedAt: BASE_NOW - 20 * MINUTE,
      checkedAt: BASE_NOW - 5 * MINUTE,
      callsSinceCheck: 4,
      nudges: 0,
      interrupted: false,
      actedAt: 0,
    };
    const errors: Array<unknown> = [];
    const deferred = Promise.withResolvers<string>();
    let mode: "fail" | "hang" = "fail";
    const watchable: Watchable<number> = {
      kept: { get: () => kept, put: (w) => (kept = w) },
      work: async () => ({ first: 1, running: [], partial: "" }),
      async *entriesFrom() {},
      async *entriesBack() {},
      ask: async () => {
        if (mode === "fail") {
          throw new Error("transient 503");
        }
        return deferred.promise;
      },
      note: async () => true,
      stop: async () => {},
      onError: (err) => errors.push(err),
    };
    const dog = new Watchdog(watchable);

    // Failed check backs off checkedAt without zeroing callsSinceCheck.
    await dog.look();
    expect(errors).toHaveLength(1);
    expect(kept.callsSinceCheck).toBe(4);
    expect(kept.checkedAt).toBe(BASE_NOW);

    // Aborted check via watch(false) leaves both checkedAt and callsSinceCheck untouched.
    await vi.advanceTimersByTimeAsync(4 * MINUTE);
    mode = "hang";
    dog.watch(true);
    const pending = dog.look();
    await Promise.resolve();
    await Promise.resolve();
    expect(dog.phase.kind).toBe("checking");
    dog.watch(false);
    expect(dog.phase).toEqual({ kind: "dormant" });
    deferred.resolve("STUCK: too late");
    await pending;
    expect(kept.callsSinceCheck).toBe(4);
    expect(kept.checkedAt).toBe(BASE_NOW);
    expect(kept.nudges).toBe(0);

    // Pure decision: HUNG verdict after the blocking call returned is ignored, never turned into a nudge.
    const decision = decideWatchdogAction(
      kept,
      { kind: "hung", reason: "call stalled" },
      1,
      true,
      [],
      Date.now(),
    );
    expect(decision).toEqual({ kind: "ignore" });
  });
});
