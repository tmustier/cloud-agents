import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import { api } from "../web/api.ts";
import { forgetSavedDrafts, recoverDraft, retryDraft, storedDraft } from "../web/draft.ts";
import { hold, letGo, sendWhatWaits } from "../web/outbox.ts";
import type { Posted } from "../web/outbox.ts";
import { reserveSession } from "../web/owner.ts";
import { afterSends, sendInOrder, stopNow } from "../web/sending.ts";
import { unsentOf } from "../web/unsent.ts";
import { storage } from "./page-data.ts";
import { fc } from "./property.ts";

const device = storage();
const tab = storage();
const who = { owner: "jo", role: "member", displayName: "Jo" } as const;
const words = fc.string({ unit: "grapheme", maxLength: 8 });

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("localStorage", device);
  vi.stubGlobal("sessionStorage", tab);
  vi.stubGlobal("navigator", {});
  vi.stubGlobal("window", new EventTarget());
  vi.stubGlobal("document", Object.assign(new EventTarget(), { visibilityState: "visible" }));
  reserveSession(who.owner);
  vi.spyOn(api, "whoami").mockResolvedValue(who);
  vi.spyOn(api, "keepDraft").mockResolvedValue({ count: 1 });
});
afterEach(() => {
  forgetSavedDrafts();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  tab.clear();
  device.clear();
});

const message = fc.record({
  agent: fc.constantFrom("rain", "snow"),
  words,
  steer: fc.boolean(),
  losses: fc.nat(2),
  refused: fc.boolean(),
  at: fc.integer({ min: 0, max: 4 }),
});

it("reopens a shuffled outbox in writing order, retries a lost answer as the same send, and returns only refusals", async () => {
  const send = vi.spyOn(api, "send");
  await fc.assert(
    fc.asyncProperty(fc.array(message, { minLength: 1, maxLength: 8 }), async (messages) => {
      vi.clearAllMocks();
      tab.clear();
      const pending = messages.map(({ agent, words, steer, losses, refused, at }, i) => {
        vi.setSystemTime(at);
        const key = `m${i}`;
        const body = { text: words, steer, files: [], id: key };
        hold({ kind: "message", key, agent, body, written: [words] });
        const name = `unsent/message/${key}`;
        const raw = device.getItem(name);
        if (!raw) {
          throw new Error("missing held send");
        }
        letGo(key);
        return { key, agent, body, losses, refused, name, raw };
      });
      for (const { name, raw } of pending.toReversed()) {
        device.setItem(name, raw);
      }
      const attempts = new Map<string, number>();
      send.mockClear().mockImplementation(async (_agent, body) => {
        const turn = attempts.get(body.id) ?? 0;
        attempts.set(body.id, turn + 1);
        const one = pending.find(({ key }) => key === body.id);
        if (!one) {
          throw new Error("unexpected send");
        }
        if (turn < one.losses) {
          throw turn === 0 ? new TypeError("offline") : new DOMException("late", "TimeoutError");
        }
        if (one.refused) {
          throw new Error("No such chat");
        }
        return { operationId: body.id };
      });
      sendWhatWaits();
      sendWhatWaits();
      await vi.runAllTimersAsync();
      expect(unsentOf("message/").size).toBe(0);
      for (const agent of ["rain", "snow"]) {
        const oneChat = pending.filter((one) => one.agent === agent);
        const attempts = send.mock.calls.flatMap(([to, body]) => (to === agent ? [body] : []));
        expect(attempts).toEqual(
          oneChat.flatMap(({ body, losses }) => Array.from({ length: losses + 1 }, () => body)),
        );
        const refused = oneChat.filter((one) => one.refused);
        expect(
          storedDraft(agent)
            .flatMap((part, index) => (typeof part === "string" && index % 2 === 0 ? [part] : []))
            .toSorted(),
        ).toEqual(refused.map((one) => one.body.text).toSorted());
        expect(retryDraft(agent)?.key).toBe(refused.length === 1 ? refused[0]?.key : undefined);
        recoverDraft(agent, new Set(oneChat.map(({ key }) => key)));
        expect(storedDraft(agent)).toEqual([]);
      }
      await vi.runAllTimersAsync();
    }),
  );
});

function start(task: string, model: string): Posted {
  const row = { task, model };
  return {
    key: "same",
    kind: "start",
    row,
    written: [task],
    body: {
      ...row,
      files: [],
      thinking: "high",
      speed: "standard",
      sendsDraft: true,
      requestId: `new:same:${model}`,
    },
  };
}

it("an old replay cannot send, reject or erase a replacement made by another tab under the same key", async () => {
  vi.resetModules();
  const other = await import("../web/outbox.ts");
  const owner = await import("../web/owner.ts");
  owner.readDeviceSession();
  vi.resetModules();
  const reopened = await import("../web/outbox.ts");
  (await import("../web/owner.ts")).readDeviceSession();
  const ask = vi.spyOn(api, "start");
  const identity = vi.spyOn(api, "whoami");
  await fc.assert(
    fc.asyncProperty(
      words,
      fc.constantFrom("identifying", "accepted", "refused", "offline"),
      fc.integer({ min: -1, max: 1 }),
      async (task, phase, clock) => {
        vi.clearAllMocks();
        tab.clear();
        const answer = Promise.withResolvers<void>();
        identity.mockImplementation(async () => {
          if (phase === "identifying") {
            await answer.promise;
          }
          return who;
        });
        ask.mockClear().mockImplementation(async () => {
          await answer.promise;
          if (phase === "refused") {
            throw new Error("no such model");
          }
          if (phase === "offline") {
            throw new TypeError("offline");
          }
          return { id: "agent" };
        });
        vi.setSystemTime(Date.now() + 3);
        other.hold(start(task, "old"));
        sendWhatWaits();
        await vi.advanceTimersByTimeAsync(0);
        other.takeBack("same");
        vi.setSystemTime(Date.now() + clock);
        reopened.hold(start(task, "new"));
        const replacement = device.getItem("unsent/message/same");
        expect(replacement).not.toBeNull();
        answer.resolve();
        await vi.advanceTimersByTimeAsync(0);
        expect(ask).toHaveBeenCalledTimes(phase === "identifying" ? 0 : 1);
        expect(device.getItem("unsent/message/same")).toBe(replacement);
        expect(storedDraft("new")).toEqual([]);
        reopened.takeBack("same");
        await vi.runAllTimersAsync();
      },
    ),
  );
});

it("issues Stop at once, catches up only earlier sends, then delivers later ones in order", async () => {
  const action = fc.record({ takenBack: fc.boolean(), fails: fc.boolean() });
  await fc.assert(
    fc.asyncProperty(
      fc.scheduler(),
      fc.array(action, { minLength: 1, maxLength: 8 }),
      fc.nat(),
      async (order, plan, split) => {
        const at = split % (plan.length + 1);
        const trace: Array<string> = [];
        const send = (first: number, last: number) =>
          plan.slice(first, last).map(({ takenBack, fails }, i) => {
            const key = `send ${first + i}`;
            const undo = new AbortController();
            const result = sendInOrder(
              "chat",
              { key, text: "Same" },
              async () => {
                trace.push(key);
                await order.schedule(Promise.resolve(), key);
                if (fails) {
                  throw new Error("refused");
                }
              },
              undo.signal,
            );
            if (takenBack) {
              undo.abort();
            }
            return result;
          });
        const early = send(0, at);
        const catchUp = vi.fn(async () => {
          trace.push("check");
          await order.schedule(Promise.resolve(), "check");
          trace.push("checked");
        });
        const stop = stopNow(
          "chat",
          () => {
            trace.push("stop");
            return order.schedule(Promise.resolve(), "stop");
          },
          catchUp,
        );
        const late = send(at, plan.length);
        expect(trace).toEqual(["stop"]);
        const results = await order.waitFor(
          Promise.allSettled([...early, ...late, stop, afterSends("chat")]),
        );
        expect(results.map((one) => one.status)).toEqual([
          ...plan.map(({ takenBack, fails }) => (takenBack || fails ? "rejected" : "fulfilled")),
          "fulfilled",
          "fulfilled",
        ]);
        const expected = plan.flatMap(({ takenBack }, i) => (takenBack ? [] : [`send ${i}`]));
        if (at > 0) {
          expected.splice(
            plan.slice(0, at).filter(({ takenBack }) => !takenBack).length,
            0,
            "check",
            "checked",
          );
          expect(catchUp).toHaveBeenCalledExactlyOnceWith(
            plan.slice(0, at).map((_, i) => `send ${i}`),
          );
        }
        expect(trace).toEqual(["stop", ...expected]);
        await vi.runAllTimersAsync();
      },
    ),
  );
});
