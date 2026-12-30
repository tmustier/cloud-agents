// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vite-plus/test";
import { parseAppBatch } from "../../src/app-events.ts";
import type { AppBatch } from "../../src/app-events.ts";
import { reserveSession, confirmOwner } from "../../web/owner.ts";
import { note } from "../../web/note.ts";
import { fc } from "../property.ts";

vi.stubGlobal("matchMedia", () => ({ matches: false }));
const { record } = await import("../../web/recorder.ts");
const { showInstead } = await import("../../web/hooks.ts");

const online = (value: boolean) =>
  Object.defineProperty(navigator, "onLine", { configurable: true, value });
const leave = () => window.dispatchEvent(new PageTransitionEvent("pagehide"));
const pending = "kept/recorded/2";
const saved = () => localStorage.getItem(pending);
const visit = (
  post: (body: string) => Promise<Response> = async () => new Response(null, { status: 204 }),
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
    if (!batch || typeof init.body !== "string") {
      throw new Error("Bad recording");
    }
    batches.push(batch);
    return post(init.body);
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
