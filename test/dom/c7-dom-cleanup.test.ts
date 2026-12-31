// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import { fc } from "../property.ts";
import { timelineFlags, transitionTimelinePhase } from "../../web/hooks.ts";
import type { TimelineStreamEvent, TimelineStreamPhase } from "../../web/hooks.ts";
import { Sizing, useSizing, ViewCover } from "../../web/view-cover.tsx";
import { CHANNEL } from "../../src/live-page.ts";
import { LivePage } from "../../web/live-page.tsx";
import { accountAddLink } from "../../web/settings-connections.tsx";
import type { AccountAddPhase } from "../../web/settings-connections.tsx";
import { modelSignInPhaseFrom } from "../../web/settings-models.tsx";

function SizingHost() {
  const { views } = useSizing(false);
  return createElement(
    Sizing,
    { value: views.hold },
    createElement(ViewCover, { kind: "file", id: "unmount-check" }),
  );
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("clears useSizing's 1.5s timeout on unmount", () => {
  const root = createRoot(document.createElement("div"));
  act(() => {
    root.render(createElement(SizingHost));
  });
  expect(vi.getTimerCount()).toBe(1);

  act(() => {
    root.unmount();
  });
  expect(vi.getTimerCount()).toBe(0);
});

it("cancels LivePage's onLoad animation frame on unmount and stops on second load", () => {
  const cancelled: Array<number> = [];
  let nextFrame = 1;
  vi.stubGlobal("requestAnimationFrame", () => nextFrame++);
  vi.stubGlobal("cancelAnimationFrame", (id: number) => {
    cancelled.push(id);
  });

  const host = document.createElement("div");
  const root = createRoot(host);
  act(() => {
    root.render(createElement(LivePage, { id: "p1", src: "about:blank", name: "Demo" }));
  });
  const iframe = host.querySelector("iframe");
  expect(iframe).not.toBeNull();

  act(() => {
    iframe?.dispatchEvent(new Event("load", { bubbles: true }));
  });
  expect(cancelled).toEqual([]);

  act(() => {
    root.unmount();
  });
  expect(cancelled).toEqual([1]);

  // Second load on a fresh mount stops the page.
  const host2 = document.createElement("div");
  const root2 = createRoot(host2);
  act(() => {
    root2.render(createElement(LivePage, { id: "p2", src: "about:blank", name: "Demo 2" }));
  });
  const iframe2 = host2.querySelector("iframe");
  act(() => {
    iframe2?.dispatchEvent(new Event("load", { bubbles: true }));
    iframe2?.dispatchEvent(new Event("load", { bubbles: true }));
  });
  expect(host2.textContent).toContain("tried to navigate elsewhere");
  act(() => {
    root2.unmount();
  });

  // A ready + height message arriving after onLoad's RAF recovers from failed to ready.
  const frames: Array<FrameRequestCallback> = [];
  vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => {
    frames.push(cb);
    return frames.length;
  });
  const host3 = document.createElement("div");
  document.body.append(host3);
  const root3 = createRoot(host3);
  act(() => {
    root3.render(createElement(LivePage, { id: "p3", src: "about:blank", name: "Demo 3" }));
  });
  const iframe3 = host3.querySelector("iframe")!;
  act(() => {
    iframe3.dispatchEvent(new Event("load", { bubbles: true }));
    for (const cb of frames.splice(0)) {
      cb(16);
    }
  });
  expect(iframe3.getAttribute("data-drawn")).toBe("false");
  act(() => {
    window.dispatchEvent(
      new MessageEvent("message", {
        source: iframe3.contentWindow,
        data: { channel: CHANNEL, kind: "ready" },
      }),
    );
    window.dispatchEvent(
      new MessageEvent("message", {
        source: iframe3.contentWindow,
        data: { channel: CHANNEL, kind: "height", height: 240 },
      }),
    );
  });
  expect(iframe3.getAttribute("data-drawn")).toBe("true");
  expect(iframe3.style.blockSize).toBe("240px");
  act(() => {
    root3.unmount();
  });
  host3.remove();
});

it("aborts scheduled notification renew timer and hides offer on onDeparture sign-out", async () => {
  vi.resetModules();
  const owner = await import("../../web/owner.ts");
  const notifications = await import("../../web/notifications.tsx");
  owner.reserveSession("ada");

  function App() {
    notifications.useNotificationsWhileSignedIn(false, true);
    return createElement(notifications.NotificationsOffer);
  }
  const host = document.createElement("div");
  const root = createRoot(host);
  act(() => {
    root.render(createElement(App));
  });
  expect(notifications.notificationRenewPhase()).toBe("scheduled");
  expect(vi.getTimerCount()).toBe(1);

  act(() => {
    owner.forgetAll();
  });
  expect(notifications.notificationRenewPhase()).toBe("departed");
  expect(notifications.notificationOfferPhase()).toBe("departed");
  expect(vi.getTimerCount()).toBe(0);

  act(() => {
    root.unmount();
  });
});

it("keeps OAuth account link visible across unrelated account removals until a new email appears", () => {
  const phase: AccountAddPhase = {
    phase: "awaiting_oauth",
    link: "https://oauth.example.test/start",
    existingEmails: new Set(["a@example.test", "b@example.test"]),
  };

  expect(accountAddLink(phase, [{ email: "a@example.test" }, { email: "b@example.test" }])).toBe(
    "https://oauth.example.test/start",
  );
  expect(accountAddLink(phase, [{ email: "a@example.test" }])).toBe(
    "https://oauth.example.test/start",
  );
  expect(
    accountAddLink(phase, [{ email: "a@example.test" }, { email: "new@example.test" }]),
  ).toBeUndefined();
  expect(
    accountAddLink(phase, [
      { email: "a@example.test" },
      { email: "b@example.test" },
      { email: "c@example.test" },
    ]),
  ).toBeUndefined();
  expect(accountAddLink({ phase: "idle" }, [{ email: "a@example.test" }])).toBeUndefined();
});

it("maps model login steps into explicit ModelSignInPhase variants", () => {
  expect(
    modelSignInPhaseFrom({
      id: "l1",
      provider: "anthropic",
      state: "waiting",
      note: "Wait",
      takesLink: true,
    }),
  ).toMatchObject({ phase: "waiting" });
  expect(
    modelSignInPhaseFrom({
      id: "l1",
      provider: "anthropic",
      state: "failed",
      error: "Denied",
      takesLink: true,
    }),
  ).toEqual({
    phase: "failed",
    problem: { text: "Denied", signedOut: false },
    takesLink: true,
  });
  expect(modelSignInPhaseFrom({ id: "l1", provider: "anthropic", state: "done" })).toMatchObject({
    phase: "done",
  });
});

it("never represents fresh && isFromBefore and ignores cold cache_loaded after live snapshot", async () => {
  const initialArb: fc.Arbitrary<TimelineStreamPhase> = fc.constantFrom(
    { phase: "empty" },
    { phase: "cached" },
    { phase: "live" },
  );
  const eventArb: fc.Arbitrary<TimelineStreamEvent> = fc.constantFrom(
    { type: "connect" },
    { type: "cache_loaded" },
    { type: "snapshot" },
    { type: "disconnected" },
    { type: "failed", problem: { text: "Network lost", signedOut: false, isConnection: true } },
    { type: "paused", offline: false },
    { type: "paused", offline: true },
  );

  await fc.assert(
    fc.property(initialArb, fc.array(eventArb, { maxLength: 30 }), (initial, events) => {
      let state = initial;
      for (const event of events) {
        const before = state;
        state = transitionTimelinePhase(state, event);
        const flags = timelineFlags(state);
        expect(flags.fresh && flags.isFromBefore).toBe(false);
        if (before.phase === "live" && event.type === "connect") {
          expect(state).toEqual({ phase: "live" });
          expect(flags.fresh).toBe(true);
        }
        if (before.phase === "live" && event.type === "cache_loaded") {
          expect(state).toEqual({ phase: "live" });
          expect(flags.isFromBefore).toBe(false);
        }
        if (before.phase === "reconnecting" && !before.hasCache && event.type === "cache_loaded") {
          expect(state).toEqual(before);
          expect(flags.isFromBefore).toBe(false);
        }
      }
    }),
  );
});
