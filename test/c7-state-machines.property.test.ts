import { afterEach, expect, it, vi } from "vite-plus/test";
import { fc } from "./property.ts";

function storage() {
  const here = new Map<string, string>();
  return {
    get length() {
      return here.size;
    },
    key: (index: number) => [...here.keys()][index] ?? null,
    setItem: (name: string, value: string) => void here.set(name, value),
    getItem: (name: string) => here.get(name) ?? null,
    removeItem: (name: string) => void here.delete(name),
    contents: () => Object.fromEntries(here),
  };
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("keeps OwnerSession challenged and certified mutually exclusive and departed absorbing", async () => {
  const opArb = fc.constantFrom(
    "readDevice",
    "reserveAnon",
    "reserveAda",
    "confirmAda",
    "challenge",
    "forget",
    "otherTabReplace",
  );

  await fc.assert(
    fc.asyncProperty(fc.array(opArb, { minLength: 1, maxLength: 12 }), async (ops) => {
      vi.resetModules();
      const device = storage();
      vi.stubGlobal("localStorage", device);
      vi.stubGlobal("window", new EventTarget());
      vi.stubGlobal(
        "document",
        Object.assign(new EventTarget(), { visibilityState: "visible", querySelector: () => null }),
      );
      vi.stubGlobal("fetch", async () => Response.json({ owner: "ada" }));

      const owner = await import("../web/owner.ts");
      let sawDeparted = false;

      for (const op of ops) {
        try {
          if (op === "readDevice") {
            owner.readDeviceSession();
          } else if (op === "reserveAnon") {
            owner.reserveSession();
          } else if (op === "reserveAda") {
            owner.reserveSession("ada");
          } else if (op === "confirmAda") {
            owner.confirmOwner("ada");
          } else if (op === "challenge") {
            await owner.checkAccess(
              new Response(null, { status: 401 }),
              new AbortController().signal,
            );
          } else if (op === "forget") {
            owner.forgetAll();
          } else if (op === "otherTabReplace") {
            device.setItem(owner.SESSION, JSON.stringify({ id: "other-tab", owner: "bob" }));
            owner.stillSignedInHere();
          }
        } catch {
          // SignedOut or refusal errors are expected on challenged/departed paths.
        }

        const current = owner.ownerSession();
        expect(owner.challenged).toBe(current.phase === "challenged");
        expect(owner.session).toEqual(current.session);
        // Illegal combination challenged && certified is unrepresentable.
        expect(owner.challenged && current.phase === "certified").toBe(false);
        if (sawDeparted) {
          expect(current.phase).toBe("departed");
          expect(owner.ownerSignal.aborted).toBe(true);
        }
        if (current.phase === "departed") {
          sawDeparted = true;
        }
      }
    }),
    { numRuns: 40 },
  );
});

it("clears the in-memory OAuth client secret in unsent-app on sign-out and ignores post-departure writes", async () => {
  vi.resetModules();
  vi.stubGlobal("localStorage", storage());
  vi.stubGlobal("window", new EventTarget());
  vi.stubGlobal(
    "document",
    Object.assign(new EventTarget(), { visibilityState: "visible", querySelector: () => null }),
  );

  const owner = await import("../web/owner.ts");
  const unsentAppMod = await import("../web/unsent-app.ts");
  owner.reserveSession("ada");

  const secretForm = {
    id: "gmail",
    purpose: "send" as const,
    app: { id: "cid-1", secret: "top-secret-value" },
    setup: {
      redirectUri: "https://example.test/cb",
      setup: "https://console.cloud.google.com",
    },
  };

  unsentAppMod.keepUnsentApp(secretForm);
  expect(unsentAppMod.unsentApp()).toEqual(secretForm);

  owner.forgetAll();
  expect(unsentAppMod.unsentApp()).toBeUndefined();

  // Late writes after sign-out must not retain a secret.
  unsentAppMod.keepUnsentApp(secretForm);
  expect(unsentAppMod.unsentApp()).toBeUndefined();
});

it("keeps Question<T> explicit phases consistent and departed absorbing", async () => {
  vi.resetModules();
  const device = storage();
  vi.stubGlobal("localStorage", device);
  vi.stubGlobal("window", new EventTarget());
  vi.stubGlobal(
    "document",
    Object.assign(new EventTarget(), { visibilityState: "visible", querySelector: () => null }),
  );

  const owner = await import("../web/owner.ts");
  const { Question } = await import("../web/question.ts");
  owner.reserveSession("ada");

  const first = Promise.withResolvers<string>();
  const second = Promise.withResolvers<string>();
  let calls = 0;
  const q = new Question<string>(
    "c7-test",
    () => (++calls === 1 ? first.promise : second.promise),
    { device: (v) => v },
  );

  expect(q.state().phase).toBe("empty");
  const p1 = q.refresh();
  expect(q.state()).toMatchObject({ phase: "empty", isAsked: true });

  first.resolve("v1");
  await p1;
  expect(q.state()).toMatchObject({ phase: "ready", value: "v1", isAsked: false });

  const p2 = q.refresh();
  q.patch((v) => `${v}+patched`);
  expect(q.state()).toMatchObject({ phase: "ready", value: "v1+patched", isAsked: true });

  owner.forgetAll();
  expect(q.state()).toEqual({ phase: "departed" });
  expect(q.known()).toEqual({
    value: undefined,
    isWhole: false,
    problem: undefined,
    isAsked: false,
  });

  second.resolve("late-v2");
  await p2;
  q.patch((v) => `${v}+late`);
  q.change((v) => `${v}+late`);
  await q.refresh();
  expect(q.state()).toEqual({ phase: "departed" });
  expect(q.known().value).toBeUndefined();
});

it("cancels cards-ahead handOver 1s timer immediately when claimed by readMedia", async () => {
  vi.resetModules();
  vi.useFakeTimers();
  vi.stubGlobal("localStorage", storage());
  vi.stubGlobal("window", new EventTarget());
  vi.stubGlobal(
    "document",
    Object.assign(new EventTarget(), {
      visibilityState: "visible",
      querySelector: () => null,
      querySelectorAll: () => [],
    }),
  );

  const signals: Array<AbortSignal | null | undefined> = [];
  vi.stubGlobal(
    "fetch",
    (_src: string, { signal }: RequestInit) =>
      new Promise<Response>((_resolve, reject) => {
        signals.push(signal);
        signal?.addEventListener("abort", () => reject(new Error("aborted")));
      }),
  );

  const { aheadPicturePhase, handOver, readAhead } = await import("../web/cards-ahead.ts");
  const { readMedia } = await import("../web/media.ts");

  const stop = new AbortController();
  const work = readAhead(["/api/files/pic1"], stop.signal);
  await vi.advanceTimersByTimeAsync(350);
  expect(aheadPicturePhase()).toBe("reading");
  expect(signals).toHaveLength(1);

  handOver(["/api/files/pic1"]);
  expect(aheadPicturePhase()).toBe("handing_over");
  expect(vi.getTimerCount()).toBe(1);

  const viewer = new AbortController();
  const viewing = readMedia("/api/files/pic1", viewer.signal);
  expect(aheadPicturePhase()).toBe("idle");
  expect(vi.getTimerCount()).toBe(0);
  expect(signals[0]?.aborted).toBe(false);

  // Because the prefetcher released its ref on claim, aborting the viewer aborts the fetch immediately.
  stop.abort();
  viewer.abort();
  await Promise.resolve();
  expect(signals[0]?.aborted).toBe(true);
  await viewing;
  await work;
});

it("guards overlapping calls in web/reading.ts until every active call ends", async () => {
  vi.resetModules();
  vi.stubGlobal("window", new EventTarget());
  const doc = Object.assign(new EventTarget(), { visibilityState: "hidden" });
  vi.stubGlobal("document", doc);

  const { isReading, readDuringCall, whileReading } = await import("../web/reading.ts");

  let active = false;
  const stop = whileReading(
    () => {
      active = true;
      return () => {
        active = false;
      };
    },
    { throughCalls: true },
  );

  expect(isReading(true)).toBe(false);
  expect(active).toBe(false);

  const callA = new AbortController();
  const callB = new AbortController();
  readDuringCall(callA.signal);
  readDuringCall(callA.signal);
  readDuringCall(callB.signal);
  expect(isReading(true)).toBe(true);
  expect(active).toBe(true);

  // Ending the newer call B must not end reading while call A is still active.
  callB.abort();
  expect(isReading(true)).toBe(true);
  expect(active).toBe(true);

  // Once call A also ends, hidden reading stops.
  callA.abort();
  expect(isReading(true)).toBe(false);
  expect(active).toBe(false);
  stop();
});
