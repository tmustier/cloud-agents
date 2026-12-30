import { createElement, useState } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { useRetained } from "../web/retained.ts";
import { fc } from "./property.ts";

afterEach(() => vi.unstubAllGlobals());

const action = fc.constantFrom(
  "hide",
  "show",
  "offline",
  "online",
  "pagehide",
  "pageshow",
  "resume offline",
  "call",
  "end call",
  "end previous",
  "already ended",
  "unsubscribe",
  "sign out",
);

it("runs each reader once per connected visit, only carrying a live call through a hidden tab", async () => {
  await fc.assert(
    fc.asyncProperty(
      fc.boolean(),
      fc.boolean(),
      fc.boolean(),
      fc.array(action, { maxLength: 40, size: "medium" }),
      async (visible, online, throughCalls, events) => {
        vi.resetModules();
        const screen = new EventTarget();
        const doc = Object.assign(new EventTarget(), {
          visibilityState: visible ? "visible" : "hidden",
        });
        const network = { onLine: online };
        vi.stubGlobal("window", screen);
        vi.stubGlobal("document", doc);
        vi.stubGlobal("navigator", network);
        const { isReading, whileReading, readDuringCall } = await import("../web/reading.ts");
        const { forgetAll } = await import("../web/owner.ts");
        const calls: Array<AbortController> = [];
        const actual: Array<string> = [];
        const wanted: Array<string> = [];
        const signals: Array<AbortSignal> = [];
        const stop = whileReading(
          (signal) => {
            signals.push(signal);
            actual.push("start");
            return () => {
              actual.push(signal.aborted ? "stop" : "early cleanup");
            };
          },
          { throughCalls, paused: (offline) => actual.push(offline ? "offline" : "away") },
        );
        let here = true;
        let subscribed = true;
        let signedIn = true;
        let active = false;
        let calling = false;
        function check() {
          const ready = signedIn && here && online;
          expect(isReading()).toBe(ready && visible);
          expect(isReading(true)).toBe(ready && (visible || calling));
          const next = subscribed && ready && (visible || (throughCalls && calling));
          if (active !== next) {
            wanted.push(next ? "start" : "stop");
          }
          active = next;
          if (subscribed && signedIn && !active) {
            const pause = online ? "away" : "offline";
            if (wanted.at(-1) !== pause) {
              wanted.push(pause);
            }
          }
          expect(actual).toEqual(wanted);
          expect(signals.filter((signal) => !signal.aborted)).toEqual(
            active ? signals.slice(-1) : [],
          );
        }
        check();
        for (const event of [...events, "unsubscribe" as const]) {
          switch (event) {
            case "hide":
            case "show":
              visible = event === "show";
              doc.visibilityState = visible ? "visible" : "hidden";
              doc.dispatchEvent(new Event("visibilitychange"));
              break;
            case "online":
            case "offline":
              online = network.onLine = event === "online";
              screen.dispatchEvent(new Event(event));
              break;
            case "pagehide":
            case "pageshow":
            case "resume offline":
              here = event !== "pagehide";
              if (event === "resume offline") {
                online = network.onLine = false;
              }
              screen.dispatchEvent(new Event(here ? "pageshow" : "pagehide"));
              break;
            case "call": {
              const call = new AbortController();
              calls.push(call);
              calling = true;
              readDuringCall(call.signal);
              break;
            }
            case "end call":
              calling = false;
              calls.at(-1)?.abort();
              break;
            case "end previous":
              calls.at(-2)?.abort();
              break;
            case "already ended":
              readDuringCall(AbortSignal.abort());
              break;
            case "unsubscribe":
              subscribed = false;
              stop();
              break;
            case "sign out":
              signedIn = false;
              forgetAll();
              break;
          }
          check();
        }
      },
    ),
  );
});

it.each(["offline", "pagehide", "sign out"])("cleans up even on %s inside start", async (why) => {
  vi.resetModules();
  const screen = new EventTarget();
  vi.stubGlobal("window", screen);
  vi.stubGlobal("document", Object.assign(new EventTarget(), { visibilityState: "visible" }));
  vi.stubGlobal("navigator", { onLine: true });
  const { whileReading } = await import("../web/reading.ts");
  const { forgetAll } = await import("../web/owner.ts");
  const cleaned: Array<boolean> = [];
  const stop = whileReading((signal) => {
    if (why === "sign out") {
      forgetAll();
    } else {
      screen.dispatchEvent(new Event(why));
    }
    return () => {
      cleaned.push(signal.aborted);
    };
  });
  expect(cleaned).toEqual([true]);
  stop();
  expect(cleaned).toEqual([true]);
});

const frame = fc.record({
  keep: fc.boolean(),
  value: fc.option(
    fc.oneof(
      fc.string({ unit: "grapheme" }),
      fc.boolean(),
      fc.constantFrom(0, -0, Number.NaN, null),
      fc.record({ text: fc.string() }),
      fc.constant(() => "action"),
    ),
    { nil: undefined, freq: 2 },
  ),
});

it("shows the latest defined value until an empty frame lets it go, without a render loop", async () => {
  await fc.assert(
    fc.property(fc.array(frame, { minLength: 1, maxLength: 15 }), (frames) => {
      function View() {
        const [index, advance] = useState(0);
        const current = frames[index];
        if (!current) {
          throw new Error("Missing frame");
        }
        const shown = useRetained(current.value, current.keep);
        const expected = frames
          .slice(0, index + 1)
          .findLast(({ value, keep }) => value !== undefined || !keep)?.value;
        expect(shown).toBe(expected);
        if (index + 1 < frames.length) {
          advance(index + 1);
        }
        return null;
      }
      renderToStaticMarkup(createElement(View));
    }),
  );
});
