// @vitest-environment jsdom
import { setImmediate } from "node:timers/promises";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { parseAppBatch } from "../../src/app-events.ts";
import type { AppBatch } from "../../src/app-events.ts";
import { reserveSession, confirmOwner, SESSION } from "../../web/owner.ts";
import { note } from "../../web/note.ts";
import { fc } from "../property.ts";

vi.stubGlobal("matchMedia", () => ({ matches: false }));
const { record } = await import("../../web/recorder.ts");
const { showInstead } = await import("../../web/hooks.ts");

const online = (value: boolean) =>
  Object.defineProperty(navigator, "onLine", { configurable: true, value });
const show = (visible: boolean) => {
  Object.defineProperty(document, "visibilityState", {
    configurable: true,
    value: visible ? "visible" : "hidden",
  });
  document.dispatchEvent(new Event("visibilitychange"));
};
const leave = () => window.dispatchEvent(new PageTransitionEvent("pagehide"));
const pending = "kept/recorded/2";
const saved = () => localStorage.getItem(pending);
const visit = (
  post: (body: string, signal: AbortSignal) => Promise<Response> = async () =>
    new Response(null, { status: 204 }),
) => {
  vi.useFakeTimers({
    toFake: [
      "setTimeout",
      "clearTimeout",
      "requestAnimationFrame",
      "cancelAnimationFrame",
      "Date",
      "performance",
    ],
  });
  localStorage.clear();
  reserveSession("reader");
  confirmOwner("reader");
  online(true);
  history.replaceState(null, "", "/");
  const main = document.createElement("main");
  const field = document.createElement("textarea");
  const button = document.createElement("button");
  main.append(field, button);
  main.dataset["place"] = "threads";
  document.body.replaceChildren(main);
  Object.defineProperty(document, "elementFromPoint", { configurable: true, value: () => field });
  Object.defineProperty(document.documentElement, "clientHeight", {
    configurable: true,
    value: 800,
  });
  main.getBoundingClientRect = () => new DOMRect(0, 0, 400, 800);
  const viewport = Object.assign(new EventTarget(), { height: 800, offsetTop: 0, scale: 1 });
  vi.stubGlobal("visualViewport", viewport);
  vi.stubGlobal("PerformanceObserver", { supportedEntryTypes: [] });
  const batches: Array<AppBatch> = [];
  vi.stubGlobal("fetch", (_url: string, init: RequestInit) => {
    const batch = typeof init.body === "string" && parseAppBatch(init.body);
    if (!batch || typeof init.body !== "string" || !init.signal) {
      throw new Error("Bad recording");
    }
    batches.push(batch);
    return post(init.body, init.signal);
  });
  const finish = () => {
    leave();
    return batches.flatMap(({ events }) => events);
  };
  return { main, field, button, viewport, finish, batches };
};

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.stubGlobal("matchMedia", () => ({ matches: false }));
  document.body.replaceChildren();
  Reflect.deleteProperty(document, "visibilityState");
  Reflect.deleteProperty(document, "elementFromPoint");
  Reflect.deleteProperty(document.documentElement, "clientHeight");
  Reflect.deleteProperty(navigator, "onLine");
});

it("neither kept nor posted recordings contain written words, names, blocked URLs or text from exceptions", async () => {
  await fc.assert(
    fc.property(
      fc.string({ unit: "grapheme", maxLength: 12 }),
      fc.constantFrom("'", '"', "“", "`", "", "\n"),
      fc.constantFrom(
        "secrets",
        "credentials",
        "profiles",
        "connectors",
        "projects",
        "files",
        "users",
        "logins",
        "providers",
      ),
      (suffix, quote, area) => {
        const { main, field, finish, batches } = visit();
        const text = `marzipan${suffix}`;
        main.dataset["owner"] = text;
        field.value = text;
        field.name = text;
        field.setAttribute("aria-label", text);
        field.focus();
        const stop = record();
        try {
          field.dispatchEvent(
            new InputEvent("beforeinput", { data: text, inputType: "insertText", bubbles: true }),
          );
          const message = `TypeError: Bad ${quote}${text}${quote}`;
          const error = new TypeError(message);
          error.stack = `${message}\n    at fn (${location.origin}/assets/index-123.js:23:45)`;
          window.dispatchEvent(new ErrorEvent("error", { message, error }));
          window.dispatchEvent(
            new ErrorEvent("error", {
              message: "ResizeObserver loop completed with undelivered notifications.",
            }),
          );
          document.dispatchEvent(
            Object.assign(new Event("securitypolicyviolation"), {
              violatedDirective: "img-src",
              blockedURI: `https://example.com/${text}`,
            }),
          );
          note("page broke", {
            error: message,
            under: `\n    at fn (${location.origin}/assets/index-123.js:23:45)`,
          });
          note("unreachable", { path: `/${area}/marzipan`, error: message });
          note("refused", { path: `/${area}/marzipan`, status: 403 });
          note("did", { method: "POST", path: `/${area}/marzipan?name=${text}` });
          const events = finish();
          expect(events.map(([, kind]) => kind)).toEqual(
            expect.arrayContaining([
              "opened",
              "wrote",
              "error",
              "page broke",
              "blocked",
              "unreachable",
              "refused",
              "did",
            ]),
          );
          expect(events.find(([, kind]) => kind === "wrote")?.[3]).toMatchObject({ keys: 1 });
          expect(saved()).not.toBeNull();
          expect(saved()).not.toContain("marzipan");
          const wire = JSON.stringify(batches);
          expect(wire).not.toContain("marzipan");
          expect(wire).toContain("index-123.js:23:45");
          expect(wire).toContain("data-place=threads");
          expect(wire).toContain("ResizeObserver loop completed with undelivered notifications.");
        } finally {
          stop();
          vi.useRealTimers();
        }
      },
    ),
  );
});

it("replays offline batches unchanged for the same sign-in only, dropping unprotected recordings from old pages", async () => {
  await fc.assert(
    fc.property(
      fc.constantFrom("same", "signed in again", "different"),
      fc.integer({ min: 1, max: 5 }),
      (who, count) => {
        const { finish } = visit();
        online(false);
        const end = record();
        for (let i = 0; i < count; i++) {
          window.dispatchEvent(new Event("orientationchange"));
        }
        leave();
        const offline = saved();
        end();
        if (!offline) {
          throw new Error("No offline batch");
        }
        if (who !== "same") {
          const owner = who === "different" ? "next" : "reader";
          reserveSession(owner);
          confirmOwner(owner);
        }
        localStorage.setItem(pending, offline);
        const unsafe = JSON.stringify({
          visit: "previous",
          n: 0,
          build: "old.js",
          device: "old",
          events: [[0, "error", "/", { message: "marzipan" }]],
        });
        localStorage.setItem("kept/recorded/1", JSON.stringify([unsafe]));
        online(true);
        const stop = record();
        try {
          const events = finish();
          expect(events.filter(([, kind]) => kind === "turned")).toHaveLength(
            who === "same" ? count : 0,
          );
          expect(events.filter(([, kind]) => kind === "opened")).toHaveLength(
            who === "same" ? 2 : 1,
          );
          expect(localStorage.getItem("kept/recorded/1")).toBeNull();
          expect(JSON.stringify(events)).not.toContain("marzipan");
        } finally {
          stop();
          vi.useRealTimers();
        }
      },
    ),
  );
});

const touch = (on: Element, type: "touchstart" | "touchend") => {
  const point = { clientX: 25, clientY: 20 };
  on.dispatchEvent(
    Object.assign(new Event(type, { bubbles: true }), {
      changedTouches: [point],
      touches: type === "touchstart" ? [point] : [],
    }),
  );
};

it("attributes each tap to its own press or navigation, including actions on lift and surfaces that need no click", async () => {
  await fc.assert(
    fc.property(
      fc.array(fc.constantFrom("nothing", "click", "went", "drag", "desktop", "other"), {
        minLength: 1,
        maxLength: 5,
      }),
      fc.integer({ min: 0, max: 250 }),
      (actions, delay) => {
        const { main, field, button, finish } = visit();
        const stop = record();
        try {
          showInstead("/new");
          for (const action of actions) {
            main.className = action === "desktop" ? "desktop" : "";
            button.className =
              action === "desktop" ? "screen" : action === "drag" ? "drag-surface" : "";
            touch(button, "touchstart");
            vi.advanceTimersByTime(delay);
            touch(button, "touchend");
            if (action === "went") {
              showInstead(location.pathname === "/" ? "/new" : "/");
            } else if (action === "click" || action === "other") {
              (action === "click" ? button : field).click();
            }
          }
          vi.advanceTimersByTime(500);
          const events = finish();
          expect(
            events
              .filter(([, kind]) => kind === "tapped")
              .map((event) => event[3]?.["isUnheard"] === true),
          ).toEqual(actions.map((action) => action === "nothing"));
          const reports = new Set(
            events.filter(([, kind]) => kind === "odd").map((event) => event[3]?.["what"]),
          );
          expect(reports.has("press without effect")).toBe(actions.includes("nothing"));
          expect(reports.has("press landed elsewhere")).toBe(actions.includes("other"));
        } finally {
          stop();
          vi.useRealTimers();
        }
      },
    ),
  );
});

it("reports a persistently short viewport but not one still growing as the keyboard closes", async () => {
  await fc.assert(
    fc.property(
      fc.integer({ min: 200, max: 650 }),
      fc.integer({ min: 0, max: 1250 }),
      fc.boolean(),
      (height, delay, closes) => {
        const { field, viewport, finish } = visit();
        const stop = record();
        try {
          field.focus();
          viewport.height = height;
          viewport.dispatchEvent(new Event("resize"));
          field.blur();
          vi.advanceTimersByTime(delay);
          if (closes) {
            viewport.height = 800;
          }
          vi.advanceTimersByTime(3000);
          const events = finish();
          expect(
            events.some(
              ([, kind, , details]) =>
                kind === "odd" && details?.["what"] === "keyboard that is not there",
            ),
          ).toBe(!closes);
          expect(
            events.some(([, kind, , details]) => kind === "room" && details?.["left"] === height),
          ).toBe(true);
        } finally {
          stop();
          vi.useRealTimers();
        }
      },
    ),
  );
});

it("reports a field that stays under the keyboard but not one the page is about to make room for", async () => {
  await fc.assert(
    fc.property(
      fc.integer({ min: 200, max: 650 }),
      fc.integer({ min: 0, max: 1250 }),
      fc.boolean(),
      (height, delay, makesRoom) => {
        const { field, viewport, finish } = visit();
        const at = vi.spyOn(field, "getBoundingClientRect");
        at.mockReturnValue(new DOMRect(60, 730, 220, 40));
        const stop = record();
        try {
          field.focus();
          viewport.height = height;
          vi.advanceTimersByTime(delay);
          if (makesRoom) {
            at.mockReturnValue(new DOMRect(60, height - 60, 220, 40));
          }
          vi.advanceTimersByTime(3000);
          expect(
            finish().some(
              ([, kind, , details]) => kind === "odd" && details?.["what"] === "box out of sight",
            ),
          ).toBe(!makesRoom);
        } finally {
          stop();
          at.mockRestore();
          vi.useRealTimers();
        }
      },
    ),
  );
});

it("drains the newest offline batches without another gesture, retrying identical bytes only on transient failures", async () => {
  const reply = fc.record({ status: fc.constantFrom(204, 400, 503, 0), last: fc.boolean() });
  await fc.assert(
    fc.asyncProperty(
      fc.integer({ min: 1, max: 25 }),
      fc.array(reply, { maxLength: 10 }),
      async (size, replies) => {
        const count = replies.length === 0 ? size : Math.min(19, size);
        const flights: Array<{ body: string; result: PromiseWithResolvers<Response> }> = [];
        visit((body) => {
          const result = Promise.withResolvers<Response>();
          flights.push({ body, result });
          return result.promise;
        });
        online(false);
        const stop = record();
        try {
          for (let i = 0; i < count; i++) {
            note("opened a pdf", { pages: i });
            show(false);
            show(true);
          }
          expect(flights).toHaveLength(0);
          online(true);
          window.dispatchEvent(new Event("online"));
          const first = new Map<number, string>();
          const done = new Set<number>();
          const responses = [...replies];
          for (let round = 0; round <= count + replies.length + 1; round++) {
            vi.advanceTimersByTime(30_000);
            const replying = new Set<number>();
            while (flights.length > 0) {
              const { status, last } = responses.shift() ?? { status: 204, last: false };
              const flight = last ? flights.pop() : flights.shift();
              const batch = flight && parseAppBatch(flight.body);
              if (!flight || !batch) {
                throw new Error("Unparseable flight");
              }
              const { n } = batch;
              expect(done.has(n) || replying.has(n)).toBe(false);
              replying.add(n);
              expect(flight.body).toBe(first.get(n) ?? flight.body);
              first.set(n, flight.body);
              if (status === 204 || status === 400) {
                done.add(n);
              }
              if (status === 0) {
                flight.result.reject(new TypeError("Offline"));
              } else {
                flight.result.resolve(new Response(null, { status }));
              }
            }
            await setImmediate();
            if (saved() === null) {
              break;
            }
          }
          const want = Array.from({ length: count }, (_, i) => i).slice(-20);
          expect([...done].sort((a, b) => a - b)).toEqual([...want, count]);
          const final = parseAppBatch(first.get(count) ?? "");
          expect(final?.events.map(([, kind]) => kind)).toEqual(
            expect.arrayContaining(["brought back", "online"]),
          );
          expect(saved()).toBeNull();
        } finally {
          stop();
          vi.useRealTimers();
        }
      },
    ),
  );
});

it("accounts for every event evicted before sealing, even when the lost marker itself fills a batch", async () => {
  await fc.assert(
    fc.property(
      fc.oneof(
        fc.integer({ min: 0, max: 50 }),
        fc.constantFrom(3998, 3999, 4000, 4999, 5000, 5999),
      ),
      (count) => {
        const { batches } = visit();
        const stop = record();
        try {
          for (let i = 0; i < count; i++) {
            note("opened a pdf", { pages: i });
          }
          vi.advanceTimersByTime(30_000);
          const events = batches.flatMap((batch) => batch.events);
          const lost = events.find(([, kind]) => kind === "lost")?.[3]?.["events"] ?? 0;
          expect(lost).toBe(1 + count - events.filter(([, kind]) => kind !== "lost").length);
          const pages = events
            .filter(([, kind]) => kind === "opened a pdf")
            .map((event) => event[3]?.["pages"]);
          expect(pages).toEqual(
            Array.from({ length: pages.length }, (_, i) => count - pages.length + i),
          );
        } finally {
          stop();
          vi.useRealTimers();
        }
      },
    ),
  );
});

it("works with unavailable or full storage and does no synchronous layout, storage or posting on input", async () => {
  await fc.assert(
    fc.property(
      fc.constantFrom("read", "write", "both"),
      fc.boolean(),
      fc.integer({ min: 1, max: 800 }),
      (fault, key, beforeDue) => {
        const { field, button, batches } = visit();
        field.focus();
        const read = Storage.prototype.getItem;
        const get = vi.spyOn(Storage.prototype, "getItem").mockImplementation(function (
          this: Storage,
          name,
        ) {
          if (name !== SESSION && fault !== "write") {
            throw new DOMException("unavailable", "SecurityError");
          }
          return read.call(this, name);
        });
        const write = vi.spyOn(Storage.prototype, "setItem");
        if (fault !== "read") {
          write.mockImplementation(() => {
            throw new DOMException("full", "QuotaExceededError");
          });
        }
        const measure = vi.spyOn(Element.prototype, "getBoundingClientRect");
        const stop = record();
        try {
          vi.advanceTimersByTime(30_000 - beforeDue);
          vi.clearAllMocks();
          if (key) {
            field.dispatchEvent(
              new InputEvent("beforeinput", { inputType: "deleteContentBackward", bubbles: true }),
            );
          } else {
            touch(button, "touchstart");
            touch(button, "touchend");
            button.click();
          }
          expect(get).not.toHaveBeenCalled();
          expect(write).not.toHaveBeenCalled();
          expect(measure).not.toHaveBeenCalled();
          vi.advanceTimersByTime(beforeDue);
          expect(batches).toHaveLength(0);
          field.blur();
          vi.advanceTimersByTime(2000);
          const events = batches.flatMap((batch) => batch.events);
          expect(events.some(([, kind]) => kind === (key ? "wrote" : "tapped"))).toBe(true);
        } finally {
          stop();
          vi.restoreAllMocks();
          vi.useRealTimers();
        }
      },
    ),
  );
});

it("keeps one recording while enabled and none after disabling or losing the workspace, even during lazy load", async () => {
  const workspace = await import("../../web/workspace.ts");
  const { followRecording } = await import("../../web/recording.ts");
  const listen = vi.spyOn(workspace, "followWorkspace").mockImplementation(() => {});
  vi.useFakeTimers();
  followRecording();
  vi.useRealTimers();
  const changed = listen.mock.calls[0]?.[0];
  if (!changed) {
    throw new Error("Page did not follow recording preference");
  }
  const change = fc.constantFrom("on", "off", "gone");
  await fc.assert(
    fc.asyncProperty(
      fc.array(fc.array(change, { minLength: 1, maxLength: 5 }), { minLength: 1, maxLength: 5 }),
      async (steps) => {
        const { batches } = visit();
        try {
          for (const updates of steps) {
            for (const state of updates) {
              changed(
                state === "gone"
                  ? undefined
                  : {
                      me: { owner: "reader", role: "member", recordsUse: state === "on" },
                      members: [],
                      sharing: "private",
                    },
              );
            }
            await vi.dynamicImportSettled();
            const before = batches.length;
            leave();
            expect(batches.length - before).toBe(updates.at(-1) === "on" ? 1 : 0);
            if (updates.at(-1) !== "on") {
              expect(saved()).toBeNull();
            }
            await setImmediate();
          }
        } finally {
          changed(undefined);
          vi.useRealTimers();
        }
      },
    ),
  );
});

it("bounds stalled uploads even after eviction and ignores late successes for timed-out attempts", async () => {
  await fc.assert(
    fc.asyncProperty(fc.integer({ min: 5, max: 36 }), fc.boolean(), async (count, reverse) => {
      const held: Array<{ signal: AbortSignal; response: PromiseWithResolvers<Response> }> = [];
      let stalled = true;
      const { batches } = visit((_body, signal) => {
        if (!stalled) {
          return Promise.resolve(new Response(null, { status: 204 }));
        }
        const response = Promise.withResolvers<Response>();
        held.push({ signal, response });
        return response.promise;
      });
      const clocks: Array<AbortController> = [];
      vi.spyOn(AbortSignal, "timeout").mockImplementation(() => {
        const clock = new AbortController();
        clocks.push(clock);
        return clock.signal;
      });
      const stop = record();
      try {
        for (let i = 0; i < count; i++) {
          show(false);
          show(true);
          await setImmediate();
        }
        expect(held).toHaveLength(4);
        for (const clock of clocks) {
          clock.abort(new DOMException("Too late", "TimeoutError"));
        }
        for (const { signal, response } of reverse ? held.toReversed() : held) {
          expect(signal.aborted).toBe(true);
          response.resolve(new Response(null, { status: 204 }));
          await setImmediate();
        }
        stalled = false;
        for (let i = 0; i < count + 1 && saved() !== null; i++) {
          vi.advanceTimersByTime(30_000);
          await setImmediate();
        }
        const newest = Array.from({ length: count }, (_, n) => n).slice(-20);
        expect(batches.slice(held.length).map(({ n }) => n)).toEqual([...newest, count]);
        expect(saved()).toBeNull();
      } finally {
        stop();
        vi.restoreAllMocks();
        vi.useRealTimers();
      }
    }),
  );
});

it("says of a press without a touch what the browser said before it, and how late", async () => {
  await fc.assert(
    fc.property(fc.nat(900), fc.nat(900), (between, late) => {
      const { button, finish } = visit();
      const stop = record();
      try {
        vi.advanceTimersByTime(3000);
        const say = (event: Event, ago = 0) => {
          Object.defineProperty(event, "timeStamp", { value: performance.now() - ago });
          button.dispatchEvent(event);
        };
        const pointer = { bubbles: true, pointerType: "mouse" };
        say(new PointerEvent("pointerdown", pointer));
        vi.advanceTimersByTime(between + late);
        say(new PointerEvent("pointerup", pointer), late);
        say(new PointerEvent("click", pointer));
        const [clicked] = finish().filter(([, kind]) => kind === "clicked");
        expect(clicked?.[3]?.["news"]).toEqual([
          ["pointerdown", "mouse", 0 - (between + late), 0],
          ["pointerup", "mouse", 0 - late, late],
        ]);
      } finally {
        stop();
        vi.useRealTimers();
      }
    }),
  );
});

it("says which control a finger pressed, when and where it did, and what led to another place", () => {
  const { main, button, finish } = visit();
  main.dataset["control"] = "menu/Places main";
  button.dataset["control"] = "agent-list/Item a";
  const tick = document.createElement("label");
  button.append(tick);
  const stop = record();
  try {
    const touch = (type: string) =>
      tick.dispatchEvent(
        Object.assign(new Event(type, { bubbles: true }), {
          touches: type === "touchstart" ? [{}] : [],
          changedTouches: [{ clientX: 10, clientY: 20 }],
        }),
      );
    touch("touchstart");
    vi.advanceTimersByTime(50);
    const liftedAt = Date.now();
    touch("touchend");
    vi.advanceTimersByTime(20);
    showInstead("/a/one");
    note("did", { method: "POST", path: "/agents/0b1c/archive" });
    vi.advanceTimersByTime(5000);
    showInstead("/focus");
    const events = finish();
    const of = (kind: string) => events.filter((event) => event[1] === kind);
    expect(of("tapped")).toMatchObject([
      [liftedAt, "tapped", "/", { control: "agent-list/Item a" }],
    ]);
    expect(of("went").map((event) => event[3])).toEqual([
      { from: "/", by: "tap" },
      { from: "/a/one", by: "page" },
    ]);
    expect(of("did").map((event) => event[3])).toEqual([{ what: "POST /agents/:id/archive" }]);
  } finally {
    stop();
  }
});
