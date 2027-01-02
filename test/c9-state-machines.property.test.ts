import { describe, expect, it } from "vite-plus/test";
import {
  answeredChoice,
  failedChoice,
  initialChoice,
  isSavingChoice,
  observedChoice,
  queueChoice,
  sendingChoice,
  showingChoice,
} from "../web/chat-choice.ts";
import {
  detachViewport,
  FOLLOWING_ASK,
  FOLLOWING_END,
  holdViewport,
  initialViewportMode,
  isAtAskMode,
  isAtEndMode,
  isAwayMode,
  isHoldingMode,
  isJumpingMode,
  onViewportJumpSettled,
  onViewportLeadingAsk,
  onViewportLeaveAsk,
  onViewportClosed,
  onViewportOpened,
  onViewportResizeNearEnd,
  onViewportScroll,
} from "../web/chat-viewport.ts";
import type { ChatViewportMode } from "../web/chat-viewport.ts";
import { pruneKeys } from "../web/focus.ts";
import {
  AWAY_MS,
  evaluateFocusReturn,
  initialFocusReturn,
  onVisibilityChange,
} from "../web/focus-return.ts";
import type { VisibilityAwayState } from "../web/focus-return.ts";
import {
  commitAction,
  failAction,
  heldKey,
  holdAction,
  markActionSettled,
  OTHER_TARGET,
  pruneHeldActions,
  settleAction,
  undoAction,
} from "../web/held-machine.ts";
import type { HeldAction, HeldTarget } from "../web/held-machine.ts";
import { IDLE_SEARCH, resolveSearchState } from "../web/matching.ts";
import type { SearchQueryKey, SearchQueryState } from "../web/matching.ts";
import { fc } from "./property.ts";

describe("FocusReturnState", () => {
  it("preserves hiddenAt across listVersion polls and only arms on return after AWAY_MS on root", async () => {
    await fc.assert(
      fc.property(
        fc.boolean(),
        fc.array(
          fc.oneof(
            fc.record({
              kind: fc.constant("hide" as const),
              dt: fc.integer({ min: 0, max: 5000 }),
            }),
            fc.record({
              kind: fc.constant("show" as const),
              dt: fc.integer({ min: 0, max: AWAY_MS * 2 }),
              atRoot: fc.boolean(),
            }),
            fc.record({
              kind: fc.constant("poll" as const),
              dt: fc.integer({ min: 1000, max: 10_000 }),
            }),
          ),
          { minLength: 1, maxLength: 30 },
        ),
        (bootedFresh, events) => {
          let away: VisibilityAwayState = { phase: "visible" };
          let focus = initialFocusReturn(true, bootedFresh);
          let now = 1_000_000;
          let listVersion = 1;
          let expectedHiddenAt: number | undefined;

          for (const event of events) {
            now += event.dt;
            if (event.kind === "poll") {
              listVersion += 1;
              // Polling must never alter away tracking.
              if (expectedHiddenAt !== undefined) {
                expect(away).toEqual({ phase: "hidden", hiddenAt: expectedHiddenAt });
              }
              continue;
            }
            if (event.kind === "hide") {
              const res = onVisibilityChange(away, "hidden", now, true, listVersion);
              away = res.away;
              expectedHiddenAt ??= now;
              expect(away).toEqual({ phase: "hidden", hiddenAt: expectedHiddenAt });
              expect(res.focus).toBeUndefined();
              continue;
            }
            const wasLongAway = expectedHiddenAt !== undefined && now - expectedHiddenAt > AWAY_MS;
            const res = onVisibilityChange(away, "visible", now, event.atRoot, listVersion);
            away = res.away;
            expectedHiddenAt = undefined;
            expect(away).toEqual({ phase: "visible" });
            if (wasLongAway) {
              expect(res.focus).toEqual(
                event.atRoot ? { phase: "armed", readAt: listVersion } : { phase: "settled" },
              );
              if (res.focus !== undefined) {
                focus = res.focus;
              }
            } else {
              expect(res.focus).toBeUndefined();
            }
          }

          const evalReady = evaluateFocusReturn(focus, {
            isHome: true,
            items: [{ kind: "questions" }],
            isReady: true,
            listVersion: listVersion + 1,
          });
          expect(evalReady.opens).toBe(focus.phase === "armed");
        },
      ),
    );
  });

  it("settles once a fresh list arrives with no non-result attention items", () => {
    const armed = initialFocusReturn(true, false);
    const stillWaiting = evaluateFocusReturn(armed, {
      isHome: true,
      items: [{ kind: "result" }],
      isReady: true,
      listVersion: 0,
    });
    expect(stillWaiting.opens).toBe(false);
    expect(stillWaiting.nextFocus).toEqual(armed);

    const settled = evaluateFocusReturn(armed, {
      isHome: true,
      items: [{ kind: "result" }],
      isReady: true,
      listVersion: 1,
    });
    expect(settled.opens).toBe(false);
    expect(settled.nextFocus).toEqual({ phase: "settled" });
  });
});

describe("SearchQueryState", () => {
  it("never leaks excerpts or errors from an earlier query key while loading or idle", async () => {
    const keyArb = fc.record<SearchQueryKey>({
      query: fc.string({ minLength: 1, maxLength: 12 }),
      revision: fc.string({ maxLength: 12 }),
      withSaid: fc.boolean(),
    });
    await fc.assert(
      fc.property(keyArb, keyArb, fc.boolean(), (firstKey, secondKey, failed) => {
        const prevState: SearchQueryState = failed
          ? { phase: "failed", key: firstKey, problem: "boom" }
          : {
              phase: "ready",
              key: firstKey,
              ids: new Set(["a"]),
              found: [{ agentId: "a", row: "1", at: 1, excerpt: ["match"] }],
              corrected: "fixed",
            };

        // Same reference returns settled state.
        expect(resolveSearchState(prevState, firstKey)).toBe(prevState);

        // Clearing query returns idle.
        expect(resolveSearchState(prevState, undefined)).toEqual(IDLE_SEARCH);

        // New key object always resolves to loading, never leaking previous found/problem.
        const nextKey: SearchQueryKey = { ...secondKey };
        const resolved = resolveSearchState(prevState, nextKey);
        expect(resolved).toEqual({ phase: "loading", key: nextKey });
      }),
    );
  });
});

describe("HeldAction state machine", () => {
  it("produces collision-free keys even when IDs or items contain spaces", () => {
    const a = heldKey({ kind: "archive", ids: ["a b", "c"] });
    const b = heldKey({ kind: "archive", ids: ["a", "b c"] });
    expect(a).not.toBe(b);

    const l1 = heldKey({ kind: "later", agentId: "id with space", until: "news" });
    const l2 = heldKey({ kind: "later", agentId: "id", until: "news" });
    expect(l1).not.toBe(l2);

    const e1 = heldKey({ kind: "end", agentId: "a b", item: "c" });
    const e2 = heldKey({ kind: "end", agentId: "a", item: "b c" });
    expect(e1).not.toBe(e2);
  });

  it("enforces holding -> committing -> settled/removed and bounds retained entries", async () => {
    const targetArb: fc.Arbitrary<HeldTarget> = fc.oneof(
      fc.constant(OTHER_TARGET),
      fc.record({
        kind: fc.constant("archive" as const),
        ids: fc.array(fc.constantFrom("a", "b", "c"), { minLength: 1, maxLength: 2 }),
      }),
      fc.record({
        kind: fc.constant("later" as const),
        agentId: fc.constantFrom("a", "b"),
        until: fc.constantFrom("news" as const, "pin" as const, 1000),
      }),
      fc.record({
        kind: fc.constant("end" as const),
        agentId: fc.constantFrom("a", "b"),
        item: fc.constantFrom("sched-1", "https://example.com/a b"),
      }),
    );

    await fc.assert(
      fc.property(
        fc.array(
          fc.record({
            op: fc.constantFrom("hold", "undo", "commit", "settle", "fail", "answered"),
            key: fc.constantFrom("k1", "k2", "k3", "k4", "k5"),
            target: targetArb,
            dt: fc.integer({ min: 0, max: 120_000 }),
          }),
          { minLength: 1, maxLength: 40 },
        ),
        (steps) => {
          let map: ReadonlyMap<string, HeldAction> = new Map();
          let now = 10_000;
          for (const step of steps) {
            now += step.dt;
            const prev = map.get(step.key);
            switch (step.op) {
              case "hold": {
                map = holdAction(
                  map,
                  step.key,
                  { said: "Done", ms: 5000, until: now + 5000, target: step.target },
                  now,
                );
                if (prev?.phase === "committing") {
                  expect(map.get(step.key)?.phase).toBe("committing");
                } else {
                  expect(map.get(step.key)?.phase).toBe("holding");
                }
                break;
              }
              case "undo": {
                const res = undoAction(map, step.key, now);
                map = res.actions;
                expect(res.cancelled).toBe(prev?.phase === "holding");
                if (prev?.phase === "holding") {
                  expect(map.get(step.key)?.phase).toBe("undone");
                }
                break;
              }
              case "commit": {
                map = commitAction(map, step.key, step.target, undefined, now);
                expect(map.get(step.key)?.phase).toBe("committing");
                break;
              }
              case "settle": {
                map = settleAction(map, step.key, now);
                if (prev?.phase === "committing") {
                  if (prev.target.kind === "other") {
                    expect(map.get(step.key)?.phase).toBe("settled");
                  } else {
                    expect(map.has(step.key)).toBe(false);
                  }
                }
                break;
              }
              case "fail": {
                map = failAction(map, step.key);
                expect(map.has(step.key)).toBe(false);
                break;
              }
              case "answered": {
                map = markActionSettled(map, step.key, undefined, now);
                expect(map.get(step.key)?.phase).toBe("settled");
                break;
              }
            }
          }
        },
      ),
    );
  });

  it("caps retained settled/undone entries while never dropping holding or committing entries", () => {
    let map: ReadonlyMap<string, HeldAction> = new Map();
    map = holdAction(
      map,
      "held-1",
      { said: "Hold", ms: 5000, until: 6000, target: OTHER_TARGET },
      1000,
    );
    map = commitAction(map, "commit-1", OTHER_TARGET, undefined, 1000);
    for (let i = 0; i < 20; i++) {
      map = markActionSettled(map, `settled-${i}`, undefined, 1000 + i);
    }
    const pruned = pruneHeldActions(map, 1050, 5, 60_000);
    expect(pruned.get("held-1")?.phase).toBe("holding");
    expect(pruned.get("commit-1")?.phase).toBe("committing");
    const settledKeys = [...pruned.values()].flatMap((a) => (a.phase === "settled" ? [a.key] : []));
    expect(settledKeys).toHaveLength(5);
    expect(settledKeys).toEqual([
      "settled-15",
      "settled-16",
      "settled-17",
      "settled-18",
      "settled-19",
    ]);

    // TTL expiration drops old settled entries but preserves holding/committing.
    const expired = pruneHeldActions(pruned, 100_000, 5, 10_000);
    expect(expired.get("held-1")?.phase).toBe("holding");
    expect(expired.get("commit-1")?.phase).toBe("committing");
    expect([...expired.values()].filter((a) => a.phase === "settled")).toHaveLength(0);
  });
});

function checkViewportInvariants(m: ChatViewportMode): void {
  expect(isAtEndMode(m) && isAwayMode(m)).toBe(false);
  expect(isAtAskMode(m) && isJumpingMode(m)).toBe(false);
  expect(isAtEndMode(m) && isJumpingMode(m)).toBe(false);
  expect(isAtAskMode(m) && isAwayMode(m)).toBe(false);
  expect(isHoldingMode(m) && (isAtEndMode(m) || isAtAskMode(m) || isAwayMode(m))).toBe(false);
}

describe("ChatViewportMode", () => {
  it("makes illegal combinations (atEnd && away, atAsk && isJumping) unrepresentable", async () => {
    const eventArb = fc.oneof(
      fc.record({
        op: fc.constant("scroll" as const),
        nearEnd: fc.boolean(),
        wentUp: fc.boolean(),
        showsQuestionButtons: fc.boolean(),
      }),
      fc.record({ op: fc.constant("leaveAsk" as const), nearEnd: fc.boolean() }),
      fc.record({ op: fc.constant("leadingAsk" as const), hasLeadingAsk: fc.boolean() }),
      fc.record({ op: fc.constant("resizeNearEnd" as const), nearEnd: fc.boolean() }),
      fc.record({ op: fc.constant("jump" as const), target: fc.constantFrom("10", "20") }),
      fc.record({ op: fc.constant("jumpSettled" as const), found: fc.boolean() }),
      fc.record({ op: fc.constant("detach" as const), showToEnd: fc.boolean() }),
      fc.record({ op: fc.constant("toEnd" as const) }),
      fc.record({ op: fc.constantFrom("opened" as const, "closed" as const) }),
      fc.record({ op: fc.constant("hold" as const), showToEnd: fc.boolean() }),
    );

    await fc.assert(
      fc.property(
        fc.option(fc.constant("42"), { nil: undefined }),
        fc.array(eventArb, { maxLength: 50 }),
        (target, events) => {
          let mode: ChatViewportMode = initialViewportMode(target);
          checkViewportInvariants(mode);

          for (const ev of events) {
            switch (ev.op) {
              case "scroll":
                mode = onViewportScroll(mode, ev);
                break;
              case "leaveAsk":
                mode = onViewportLeaveAsk(mode, ev.nearEnd);
                break;
              case "leadingAsk": {
                const prev = mode;
                mode = onViewportLeadingAsk(mode, ev.hasLeadingAsk);
                if (prev.kind === "jumping" || prev.kind === "reading") {
                  expect(mode).toEqual(prev);
                }
                if (prev.kind === "holding") {
                  expect(mode).toEqual(ev.hasLeadingAsk ? FOLLOWING_ASK : prev);
                }
                break;
              }
              case "hold":
                mode = holdViewport(ev.showToEnd);
                break;
              case "resizeNearEnd":
                mode = onViewportResizeNearEnd(mode, ev.nearEnd);
                break;
              case "jump":
                mode = { kind: "jumping", target: ev.target };
                break;
              case "jumpSettled":
                mode = onViewportJumpSettled(ev.found);
                break;
              case "detach":
                mode = detachViewport(ev.showToEnd);
                break;
              case "opened":
                mode = onViewportOpened(mode);
                break;
              case "closed":
                mode = onViewportClosed(mode);
                break;
              case "toEnd":
                mode = FOLLOWING_END;
                break;
            }
            checkViewportInvariants(mode);
          }
        },
      ),
    );
  });

  it("leaves the start of an answer for where its reader scrolls to", () => {
    const scrolled = { wentUp: false, showsQuestionButtons: false };
    const held = holdViewport(true);
    expect(onViewportScroll(held, { ...scrolled, nearEnd: false })).toEqual(detachViewport(true));
    expect(onViewportScroll(held, { ...scrolled, nearEnd: true })).toEqual(FOLLOWING_END);
    expect(onViewportLeaveAsk(held, false)).toBe(held);
    expect(onViewportResizeNearEnd(held, true)).toBe(held);
  });

  it("stays at what was opened while it grows, until its reader scrolls to the end or closes it", () => {
    const opened = onViewportOpened(FOLLOWING_END);
    const grown = onViewportResizeNearEnd(onViewportResizeNearEnd(opened, true), false);
    expect(opened).toMatchObject({ kind: "reading", showToEnd: false });
    expect(grown).toMatchObject({ kind: "reading", showToEnd: true });
    const atEnd = { nearEnd: true, wentUp: false, showsQuestionButtons: false };
    expect(onViewportScroll(grown, atEnd)).toEqual(FOLLOWING_END);
    expect(onViewportResizeNearEnd(onViewportClosed(grown), true)).toEqual(FOLLOWING_END);
  });

  it("detaches from ask-framing cleanly on user interaction", () => {
    expect(onViewportLeaveAsk(FOLLOWING_ASK, false)).toEqual({ kind: "reading", showToEnd: false });
    expect(onViewportLeaveAsk(FOLLOWING_ASK, true)).toEqual(FOLLOWING_END);
  });
});

describe("pruneKeys", () => {
  it("prunes stale keys and preserves reference equality when unchanged", async () => {
    await fc.assert(
      fc.property(
        fc.array(fc.constantFrom("a", "b", "c", "d", "e")),
        fc.array(fc.constantFrom("a", "b", "c", "d", "e")),
        (keysArr, activeArr) => {
          const keys = new Set<string>(keysArr);
          const active = new Set<string>(activeArr);
          const pruned = pruneKeys(keys, active);
          for (const k of pruned) {
            expect(active.has(k)).toBe(true);
            expect(keys.has(k)).toBe(true);
          }
          const allActive = [...keys].every((k) => active.has(k));
          if (allActive) {
            expect(pruned).toBe(keys);
          }
        },
      ),
    );
  });
});

describe("ChatChoice discriminated invariants", () => {
  it("clears failed state when the failed choice echoes from live and never combines saving with failed", () => {
    const a = { model: "openai/gpt", thinking: "low", speed: "standard" as const };
    const b = { model: "anthropic/claude", thinking: "high", speed: "fast" as const };
    const problem = { text: "Failed", signedOut: false };

    let state = initialChoice(a);
    expect(state.phase).toBe("synced");
    expect(isSavingChoice(state)).toBe(false);
    expect(failedChoice(state)).toBeUndefined();

    state = queueChoice(state, b);
    expect(state.phase).toBe("queued");
    expect(isSavingChoice(state)).toBe(true);
    expect(failedChoice(state)).toBeUndefined();

    state = sendingChoice(state, b);
    expect(state.phase).toBe("sending");
    expect(isSavingChoice(state)).toBe(true);

    state = answeredChoice(state, b, problem);
    expect(state.phase).toBe("failed");
    expect(isSavingChoice(state)).toBe(false);
    expect(failedChoice(state)?.choice).toEqual(b);
    expect(showingChoice(state)).toEqual(a);

    // Observing the failed choice from live clears the failure back to synced.
    state = observedChoice(state, b);
    expect(state.phase).toBe("synced");
    expect(failedChoice(state)).toBeUndefined();
    expect(showingChoice(state)).toEqual(b);
  });
});
