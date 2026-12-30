// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createElement } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import type { AgentRow } from "../../clients/pi-roam/shared/agent-row.ts";
import type { SinceAsked } from "../../src/since-asked.ts";
import { fc } from "../property.ts";

import type { api as webApi } from "../../web/api.ts";
import type { ticks as webTicks } from "../../web/haptics.ts";

type MediaListener = (event: { matches: boolean }) => void;

const { motionState, pendingBriefs, loops } = vi.hoisted(() => {
  const motion = {
    reduced: false,
    listeners: new Set<MediaListener>(),
    set(next: boolean) {
      if (this.reduced === next) {
        return;
      }
      this.reduced = next;
      const event = { matches: next };
      for (const listener of this.listeners) {
        listener(event);
      }
    },
  };
  vi.stubGlobal("matchMedia", (query: string) => ({
    get matches() {
      if (query.includes("prefers-reduced-motion")) {
        return motion.reduced;
      }
      if (
        query.includes("pointer: coarse") ||
        query.includes("max-width") ||
        query.includes("width <")
      ) {
        return true;
      }
      return false;
    },
    media: query,
    addEventListener(_type: string, listener: MediaListener) {
      if (query.includes("prefers-reduced-motion")) {
        motion.listeners.add(listener);
      }
    },
    removeEventListener(_type: string, listener: MediaListener) {
      if (query.includes("prefers-reduced-motion")) {
        motion.listeners.delete(listener);
      }
    },
  }));
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  Element.prototype.getAnimations = () => [];
  const running = new Set<object>();
  Object.defineProperty(Element.prototype, "animate", {
    configurable: true,
    value: (_frames: unknown, options?: number | KeyframeAnimationOptions) => {
      const iterations = typeof options === "object" ? (options.iterations ?? 1) : 1;
      const animation = {
        addEventListener() {},
        cancel() {
          running.delete(animation);
        },
        finish() {},
        finished: Promise.resolve(),
        ready: Promise.resolve(),
        updatePlaybackRate() {},
        effect: { getComputedTiming: () => ({ iterations }) },
      };
      if (iterations === Infinity) {
        running.add(animation);
      }
      return animation;
    },
  });
  return {
    motionState: motion,
    loops: running,
    pendingBriefs: new Array<{
      id: string;
      resolve: (value: SinceAsked) => void;
      reject: (error: Error) => void;
    }>(),
  };
});

vi.mock("../../web/api.ts", async (original) => {
  const actual = await original<{ api: typeof webApi }>();
  return {
    ...actual,
    api: {
      ...actual.api,
      sinceAsked(id: string) {
        return new Promise<SinceAsked>((resolve, reject) => {
          pendingBriefs.push({ id, resolve, reject });
        });
      },
      draft() {
        return Promise.resolve(undefined);
      },
      pushState() {
        return Promise.resolve({ supported: false, enabled: false });
      },
    },
  };
});

vi.mock("../../web/hooks.ts", async (original) => ({
  ...(await original<object>()),
  go: () => {},
  showInstead: () => {},
  useNarrow: () => true,
}));

vi.mock("../../web/haptics.ts", () => ({
  DRAG_SURFACE: ".drag-surface",
  tickDrag() {},
  ticks: () => undefined,
  ticksWhileHeld: () => ({ tick() {}, stop() {} }),
  ticksDrags: () => undefined,
}));

vi.mock("../../web/pull-to-talk.tsx", () => ({
  usePullToTalk: () => ({
    begin: () => ({ to() {}, release() {}, interrupt() {} }),
    view: null,
  }),
}));

vi.mock("../../web/notifications.tsx", () => ({
  NotificationsOffer: () => null,
}));

vi.mock("../../web/later-dialog.tsx", () => ({
  askLater: () => {},
  useAskArchive: () => () => {},
}));

vi.mock("../../web/pictures.tsx", () => ({
  PictureViewer: () => null,
}));

import { FocusView } from "../../web/focus-view.tsx";
import type { Item } from "../../web/focus.ts";
import { HeldPresses } from "../../web/held.tsx";
import { forgetAll } from "../../web/kept.ts";
import { ListWrites, listWrites } from "../../web/list-writes.ts";
import { BRIEF_MS } from "../../web/since-asked.ts";

beforeEach(() => {
  vi.useFakeTimers({
    toFake: [
      "setTimeout",
      "clearTimeout",
      "requestAnimationFrame",
      "cancelAnimationFrame",
      "performance",
    ],
  });
  pendingBriefs.length = 0;
  loops.clear();
  motionState.set(false);
  forgetAll();
});

afterEach(() => {
  vi.useRealTimers();
  document.body.replaceChildren();
  pendingBriefs.length = 0;
  motionState.set(false);
  forgetAll();
});

type CardKind = "result" | "questions" | "missed";

function makeAgent(id: string): AgentRow {
  return {
    id,
    name: `Agent ${id}`,
    task: `Task ${id}`,
    model: "m",
    status: "idle",
    pendingApprovals: 0,
    createdAt: 1,
    updatedAt: 100,
    usageCost: 0,
    saidThrough: 1,
    activity: "Done.",
    asks: [
      {
        id: `ask-${id}`,
        question: "Proceed?",
        options: [{ label: "Yes" }, { label: "No" }],
      },
    ],
  };
}

function makeItem(id: string, kind: CardKind): Item {
  const agent = makeAgent(id);
  if (kind === "missed") {
    return {
      key: `${id}:missed`,
      kind: "missed",
      agent,
      head: agent,
      row: {
        id: `sched-${id}`,
        name: "Check",
        time: { once: 50 },
        message: "Check",
        nextAt: 50,
      },
    };
  }
  return { key: `${id}:${kind}`, kind, agent, head: agent };
}

const emptyBrief: SinceAsked = {
  before: [],
  asked: undefined,
  sent: [],
  answer: undefined,
};

let pointerSeq = 1;

type Lift = "heard" | "clicked" | "pressed again" | "covered";

function touchHero(target: EventTarget, kind: string, pointerId: number): void {
  flushSync(() => {
    target.dispatchEvent(
      new PointerEvent(kind, {
        bubbles: true,
        cancelable: true,
        pointerId,
        isPrimary: true,
        button: 0,
        clientX: 200,
        clientY: 280,
      }),
    );
  });
}

function pass(frames: number): void {
  for (let frame = 0; frame < frames; frame++) {
    flushSync(() => {
      vi.advanceTimersByTime(16);
    });
  }
}

/** Long enough for the cloud to charge fully and shiver, until its lift is heard, or what else says that it is over. */
function holdAndReleaseHero(
  hero: HTMLElement,
  expectSquish: boolean,
  lift: Lift,
  cover: () => void,
): void {
  const button = hero.querySelector<HTMLElement>("button");
  if (button === null) {
    throw new Error("Expected button inside .hero");
  }
  hero.getBoundingClientRect = () => new DOMRect(116, 201, 170, 156);
  const pointerId = pointerSeq++;
  touchHero(button, "pointerdown", pointerId);
  pass(80);
  if (expectSquish) {
    expect(hero.dataset["squish"]).toBe("");
    expect(hero.dataset["mood"]).toBe("squish");
    expect(button.style.transform).not.toBe("");
    expect(loops.size).toBe(1);
  } else {
    expect(hero.dataset["squish"]).toBeUndefined();
    expect(hero.dataset["mood"]).not.toBe("squish");
  }
  switch (lift) {
    case "heard":
      touchHero(window, "pointerup", pointerId);
      break;
    case "clicked":
      flushSync(() => {
        button.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 1 }));
      });
      break;
    case "pressed again": {
      const next = pointerSeq++;
      touchHero(button, "pointerdown", next);
      expect(loops.size).toBe(0);
      pass(24);
      touchHero(window, "pointerup", next);
      break;
    }
    case "covered":
      cover();
      break;
  }
  expect(loops.size).toBe(0);
  if (expectSquish) {
    if (lift === "covered") {
      expect(hero.dataset["mood"]).not.toBe("squish");
    } else {
      expect(hero.dataset["mood"]).toBe("glad");
      pass(90);
    }
    expect(hero.dataset["squish"]).toBeUndefined();
    expect(button.style.transform).toBe("");
  }
}

const stepArb = fc.constantFrom(
  "ready",
  "resolve-brief",
  "reject-brief",
  "timeout-brief",
  "dismiss",
  "add-card",
  "toggle-motion",
  "toggle-shown",
  "hold-hero",
  "hold-hero-clicked",
  "hold-hero-pressed-again",
  "hold-hero-covered",
);

const cardKindArb = fc.constantFrom<CardKind>("result", "questions", "missed");

it("attaches HeroPuff to any mounted Focus big cloud across arbitrary load, brief, card, and motion orders", async () => {
  let runSeq = 0;
  await fc.assert(
    fc.asyncProperty(
      fc.record({
        startsReady: fc.boolean(),
        startsShown: fc.boolean(),
        startsStill: fc.boolean(),
        initialKinds: fc.array(cardKindArb, { minLength: 0, maxLength: 3 }),
        workingCount: fc.integer({ min: 0, max: 3 }),
        steps: fc.array(stepArb, { minLength: 2, maxLength: 16 }),
      }),
      async ({ startsReady, startsShown, startsStill, initialKinds, workingCount, steps }) => {
        const prefix = `r${runSeq++}`;
        let nextId = 0;
        let isReady = startsReady;
        let isShown = startsShown;
        let items: Array<Item> = initialKinds.map((kind) =>
          makeItem(`${prefix}-${nextId++}`, kind),
        );
        const working = Array.from({ length: workingCount }, (_, i) => `Worker ${i}`);
        motionState.set(startsStill);
        const writes = listWrites(() => {});
        const host = document.createElement("div");
        document.body.append(host);
        const root = createRoot(host);

        const render = () => {
          flushSync(() => {
            root.render(
              createElement(
                ListWrites,
                { value: writes },
                createElement(
                  HeldPresses,
                  null,
                  createElement(FocusView, {
                    items,
                    agents: items.map((item) => item.agent),
                    working,
                    projects: [],
                    models: undefined,
                    approvals: {
                      waiting: [],
                      problem: undefined,
                    },
                    problem: undefined,
                    isShown,
                    isReady,
                    onLook: () => {},
                    dismiss: (key: string) => {
                      items = items.filter((one) => one.key !== key);
                    },
                    beginReply: () => ({ delivered() {}, failed() {} }),
                    refresh: async () => {},
                    onMenu: () => {},
                  }),
                ),
              ),
            );
          });
        };

        const hold = (lift: Lift) => {
          const hero = host.querySelector<HTMLElement>(".hero");
          if (hero !== null) {
            holdAndReleaseHero(hero, !motionState.reduced, lift, () => {
              isShown = false;
              render();
            });
          }
        };

        try {
          render();
          for (const step of [
            ...steps,
            "show",
            "ready",
            "resolve-brief",
            "timeout-brief",
            "hold-hero",
          ]) {
            switch (step) {
              case "show": {
                if (!isShown) {
                  isShown = true;
                  render();
                }
                break;
              }
              case "ready": {
                if (!isReady) {
                  isReady = true;
                  render();
                }
                break;
              }
              case "resolve-brief": {
                const pending = pendingBriefs.shift();
                if (pending !== undefined) {
                  pending.resolve(emptyBrief);
                  await Promise.resolve();
                  await Promise.resolve();
                  render();
                }
                break;
              }
              case "reject-brief": {
                const pending = pendingBriefs.shift();
                if (pending !== undefined) {
                  pending.reject(new Error("offline"));
                  await Promise.resolve();
                  await Promise.resolve();
                  render();
                }
                break;
              }
              case "timeout-brief": {
                flushSync(() => {
                  vi.advanceTimersByTime(BRIEF_MS + 20);
                });
                await Promise.resolve();
                break;
              }
              case "dismiss": {
                if (items.length > 0) {
                  items = items.slice(1);
                  render();
                }
                break;
              }
              case "add-card": {
                items = [...items, makeItem(`${prefix}-${nextId++}`, "result")];
                render();
                break;
              }
              case "toggle-motion": {
                flushSync(() => {
                  motionState.set(!motionState.reduced);
                });
                break;
              }
              case "toggle-shown": {
                isShown = !isShown;
                render();
                break;
              }
              case "hold-hero":
                hold("heard");
                break;
              case "hold-hero-clicked":
                hold("clicked");
                break;
              case "hold-hero-pressed-again":
                hold("pressed again");
                break;
              case "hold-hero-covered":
                if (isShown) {
                  hold("covered");
                }
                break;
            }
          }
          const hero = host.querySelector<HTMLElement>(".hero");
          expect(hero).not.toBeNull();
        } finally {
          flushSync(() => root.unmount());
          host.remove();
          pendingBriefs.length = 0;
          vi.clearAllTimers();
        }
      },
    ),
    { numRuns: 60 },
  );
});

/** Extracts the declaration block for an exact CSS selector across stylesheets. */
function declarationsFor(css: string, selector: string): string {
  const escaped = selector.replaceAll(/[.*+?^${}()|[\]\\]/g, String.raw`\$&`);
  const pattern = new RegExp(`(?:^|\\n)\\s*${escaped}\\s*\\{([^}]*)\\}`, "g");
  return [...css.matchAll(pattern)].map((match) => match[1] ?? "").join("\n");
}

it("keeps iOS .tick overlays inheriting host touch-action and prevents selection on .all-clear", async () => {
  const pageCss = readFileSync(resolve(import.meta.dirname, "../../web/page.css"), "utf8");
  const placesCss = readFileSync(resolve(import.meta.dirname, "../../web/places.css"), "utf8");

  const tickDecls = declarationsFor(pageCss, ".tick");
  const flyerChildDecls = declarationsFor(placesCss, ".flyer > :is(.busy, .flyer-name)");
  const allClearDecls = declarationsFor(placesCss, ".all-clear");

  const style = document.createElement("style");
  style.textContent = `
    button { touch-action: manipulation; }
    .hero button, .poked, .flyer { touch-action: none; }
    .field > .send { touch-action: manipulation; }
    .flyer > .busy, .flyer > .flyer-name { ${flyerChildDecls} }
    .tick { ${tickDecls} }
  `;
  document.head.append(style);

  const hadSwitch = "switch" in HTMLInputElement.prototype;
  if (!hadSwitch) {
    Object.defineProperty(HTMLInputElement.prototype, "switch", {
      configurable: true,
      get: () => false,
      set: () => {},
    });
  }
  const { ticks } = await vi.importActual<{ ticks: typeof webTicks }>("../../web/haptics.ts");

  type Surface = "hero" | "poked" | "flyer-busy" | "flyer-name" | "send" | "plain";
  const expected: Record<Surface, string> = {
    hero: "none",
    poked: "none",
    "flyer-busy": "none",
    "flyer-name": "none",
    send: "manipulation",
    plain: "manipulation",
  };

  try {
    await fc.assert(
      fc.property(
        fc.array(
          fc.constantFrom<Surface>("hero", "poked", "flyer-busy", "flyer-name", "send", "plain"),
          { minLength: 1, maxLength: 8 },
        ),
        (surfaces) => {
          const cleanups: Array<() => void> = [];
          const container = document.createElement("div");
          document.body.append(container);
          try {
            for (const kind of surfaces) {
              let host: HTMLElement;
              if (kind === "hero") {
                const wrap = document.createElement("div");
                wrap.className = "hero";
                host = document.createElement("button");
                wrap.append(host);
                container.append(wrap);
              } else if (kind === "poked") {
                host = document.createElement("button");
                host.className = "poked";
                container.append(host);
              } else if (kind === "flyer-busy" || kind === "flyer-name") {
                const flyer = document.createElement("button");
                flyer.className = "flyer";
                host = document.createElement("span");
                host.className = kind === "flyer-busy" ? "small-cloud busy" : "flyer-name";
                flyer.append(host);
                container.append(flyer);
              } else if (kind === "send") {
                const field = document.createElement("div");
                field.className = "field";
                host = document.createElement("button");
                host.className = "send";
                field.append(host);
                container.append(field);
              } else {
                host = document.createElement("button");
                container.append(host);
              }
              const stop = ticks(host);
              if (stop !== undefined) {
                cleanups.push(stop);
              }
              const tick = host.querySelector<HTMLElement>(":scope > label.tick");
              if (tick === null) {
                throw new Error(`Expected .tick overlay on ${kind}`);
              }
              expect(getComputedStyle(host).touchAction).toBe(expected[kind]);
              expect(getComputedStyle(tick).touchAction).toBe(expected[kind]);
            }
          } finally {
            for (const stop of cleanups) {
              stop();
            }
            container.remove();
          }
        },
      ),
    );
  } finally {
    style.remove();
    if (!hadSwitch) {
      Reflect.deleteProperty(HTMLInputElement.prototype, "switch");
    }
  }

  expect(tickDecls).toMatch(/\buser-select:\s*none\b/);
  expect(tickDecls).toMatch(/-webkit-user-select:\s*none\b/);
  expect(tickDecls).toMatch(/-webkit-touch-callout:\s*none\b/);
  expect(allClearDecls).toMatch(/\buser-select:\s*none\b/);
  expect(allClearDecls).toMatch(/-webkit-user-select:\s*none\b/);
});
