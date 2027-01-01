import { locks } from "node:worker_threads";
import type { Posted } from "../web/outbox.ts";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

function storageOf(held: Map<string, string>) {
  return {
    get length() {
      return held.size;
    },
    key: (index: number) => [...held.keys()][index] ?? null,
    getItem: (name: string) => held.get(name) ?? null,
    setItem: (name: string, value: string) => void held.set(name, value),
    removeItem: (name: string) => void held.delete(name),
  };
}

const tab = new Map<string, string>();
const device = new Map<string, string>();
vi.stubGlobal("sessionStorage", storageOf(tab));
vi.stubGlobal("localStorage", storageOf(device));
let page = new EventTarget();
vi.stubGlobal("window", page);
const screen = Object.assign(new EventTarget(), { visibilityState: "visible" });
vi.stubGlobal("document", screen);
// Node has locks of its own.
vi.stubGlobal("navigator", {});

const signedOut = Object.assign(new Error("You're signed out."), { name: "SignedOut" });
const lost = new TypeError("Load failed");
const worker = {
  answers: [] as Array<Error | object>,
  asked: [] as Array<{ to: string; id: string }>,
  identities: [] as Array<object>,
};
async function answer(to: string, id: string) {
  worker.asked.push({ to, id });
  const next = worker.answers.shift() ?? { id: "made", operationId: id };
  if (next instanceof Error) {
    throw next;
  }
  return next;
}
vi.mock("../web/api.ts", () => ({
  api: {
    keepDraft: async () => ({ count: 0 }),
    whoami: async () => worker.identities.shift() ?? { owner: "ada" },
    send: (agent: string, { id }: { id: string }) => answer(agent, id),
    start: ({ requestId }: { requestId: string }) => answer("new", requestId),
  },
}));
vi.mock("../web/hooks.ts", () => ({
  problemOf: (error: Error) => ({ text: error.message, signedOut: false }),
}));
vi.mock("../web/kept.ts", () => ({ storedWorkspace: () => ({ me: { owner: "ada" } }) }));

const { api } = await import("../web/api.ts");
const drafts = await import("../web/draft.ts");
const outbox = await import("../web/outbox.ts");
const { sendInOrder, stopNow } = await import("../web/sending.ts");

const body = { text: "Hello", files: [], steer: true, id: "m1" };
const message = { kind: "message" as const, key: "m1", agent: "a", written: ["Hello"], body };
const waits = vi.fn<(why: string | undefined) => void>();
const post = () => {
  outbox.hold(message);
  return outbox.sendHeld("m1", () => api.send("a", body), waits);
};
const onDevice = () => [...device.keys()].filter((name) => name.startsWith("unsent/message/"));

beforeEach(() => {
  vi.useFakeTimers();
  vi.restoreAllMocks();
  vi.stubGlobal("navigator", {});
  screen.visibilityState = "visible";
  tab.clear();
  device.clear();
  waits.mockClear();
  Object.assign(worker, { answers: [], asked: [], identities: [] });
});

describe("a message without a connection", () => {
  it("stays on the device and goes out by itself, each time as the same message", async () => {
    worker.answers = [lost, lost];
    const sent = post();
    await vi.advanceTimersByTimeAsync(500);
    expect(waits).toHaveBeenCalledWith("Waiting for a connection");
    expect(onDevice()).toHaveLength(1);
    page.dispatchEvent(new Event("online"));
    await vi.advanceTimersByTimeAsync(0);
    expect(worker.asked).toHaveLength(2);
    await vi.runAllTimersAsync();
    await expect(sent).resolves.toMatchObject({ operationId: "m1" });
    expect(new Set(worker.asked.map(({ id }) => id))).toEqual(new Set(["m1"]));
    expect(onDevice()).toEqual([]);
  });

  it("goes out again when the phone cut its request off as it put the page away", async () => {
    worker.answers = [new DOMException("Fetch is aborted", "AbortError")];
    const sent = post();
    await vi.runAllTimersAsync();
    await expect(sent).resolves.toMatchObject({ operationId: "m1" });
    expect(worker.asked.map(({ id }) => id)).toEqual(["m1", "m1"]);
    expect(onDevice()).toEqual([]);
  });

  it("goes out again when the Worker turned it away only for now, and says why it waits", async () => {
    worker.answers = [
      Object.assign(new Error("GitHub's limit on requests is used up for now."), {
        name: "ForNow",
      }),
    ];
    const sent = post();
    await vi.runAllTimersAsync();
    await expect(sent).resolves.toMatchObject({ operationId: "m1" });
    expect(worker.asked.map(({ id }) => id)).toEqual(["m1", "m1"]);
    expect(waits).toHaveBeenCalledWith(
      "GitHub's limit on requests is used up for now. Trying again…",
    );
  });

  it("is not tried again once the Worker refuses it", async () => {
    worker.answers = [new Error("No room.")];
    await expect(post()).rejects.toThrow("No room.");
    expect(onDevice()).toEqual([]);
  });

  it("can be taken back while it waits", async () => {
    worker.answers = [lost];
    const sent = post().catch(outbox.wasTakenBack);
    await vi.advanceTimersByTimeAsync(500);
    outbox.takeBack("m1");
    await expect(sent).resolves.toBe(true);
    expect(onDevice()).toEqual([]);
    await vi.runAllTimersAsync();
    expect(worker.asked).toHaveLength(1);
    await expect(post()).resolves.toMatchObject({ operationId: "m1" });
  });

  it("can be taken back and sent again while it waits behind another", async () => {
    const chat = async () => {
      const signal = outbox.hold(message);
      const deliver = async () =>
        void (await outbox.sendHeld("m1", () => api.send("a", body), waits));
      await sendInOrder("a", { key: "m1", text: "Hello" }, deliver, signal);
    };
    const first = Promise.withResolvers<void>();
    const ahead = sendInOrder("a", { key: "m0", text: "First" }, () => first.promise);
    const sent = chat().catch(outbox.wasTakenBack);
    outbox.takeBack("m1");
    await expect(sent).resolves.toBe(true);
    expect(onDevice()).toEqual([]);
    const again = chat();
    first.resolve();
    await Promise.all([ahead, again]);
    expect(worker.asked).toEqual([{ to: "a", id: "m1" }]);
  });

  it("checks undo again when a queued lock wakes after a same-key retry", async () => {
    const gate = Promise.withResolvers<void>();
    const locks: Array<AbortSignal> = [];
    vi.stubGlobal("navigator", {
      locks: {
        async request(
          _name: string,
          { signal }: { signal: AbortSignal },
          work: () => Promise<void>,
        ) {
          locks.push(signal);
          if (locks.length === 1) {
            await gate.promise;
          }
          return work();
        },
      },
    });
    const first = post().catch(outbox.wasTakenBack);
    outbox.takeBack("m1");
    const slow = Promise.withResolvers<void>();
    const retry = outbox.hold(message);
    const sent = outbox.sendHeld("m1", () => slow.promise, waits).catch(outbox.wasTakenBack);
    gate.resolve();
    await expect(first).resolves.toBe(true);
    expect(locks.map((signal) => signal.aborted)).toEqual([true, false]);
    expect(worker.asked).toEqual([]);
    expect(onDevice()).toHaveLength(1);
    outbox.takeBack("m1");
    expect(retry.aborted).toBe(true);
    slow.resolve();
    await expect(sent).resolves.toBe(true);
  });

  it("aborts the retried request and ignores its result and cleanup after another try", async () => {
    const started = Promise.withResolvers<AbortSignal>();
    const late = Promise.withResolvers<void>();
    let tries = 0;
    outbox.hold(message);
    const first = outbox
      .sendHeld(
        "m1",
        async (signal) => {
          if (++tries === 1) {
            throw lost;
          }
          started.resolve(signal);
          await late.promise;
        },
        waits,
      )
      .catch((error: unknown) => {
        outbox.letGo("m1", error);
        return outbox.wasTakenBack(error);
      });
    await vi.advanceTimersByTimeAsync(1000);
    const inFlight = await started.promise;
    outbox.takeBack("m1");
    const next = Promise.withResolvers<void>();
    outbox.hold(message);
    const second = outbox.sendHeld("m1", () => next.promise, waits);
    expect(inFlight.aborted).toBe(true);
    late.resolve();
    await expect(first).resolves.toBe(true);
    expect(onDevice()).toHaveLength(1);
    next.resolve();
    await second;
    expect(onDevice()).toEqual([]);
  });

  it("doesn't put back or send a message undone while checking its author", async () => {
    const identity = Promise.withResolvers<Awaited<ReturnType<typeof api.whoami>>>();
    const who = vi.spyOn(api, "whoami").mockReturnValueOnce(identity.promise);
    device.set("unsent/message/m1", JSON.stringify({ ...message, at: 1, owner: "ada" }));
    outbox.sendWhatWaits();
    await vi.advanceTimersByTimeAsync(0);
    expect(who).toHaveBeenCalledOnce();
    outbox.takeBack("m1");
    identity.resolve({ owner: "ada", role: "member", displayName: "Ada" });
    await vi.runAllTimersAsync();
    expect(worker.asked).toEqual([]);
    expect(onDevice()).toEqual([]);
    expect(drafts.storedDraft("a")).toEqual(["Hello"]);
  });

  it("keeps the send pending until the Worker identifies its owner", async () => {
    const held = JSON.stringify({ ...message, at: 1, owner: "ada" });
    device.set("unsent/message/m1", held);
    worker.identities = [{}];
    outbox.sendWhatWaits();
    await vi.advanceTimersByTimeAsync(0);
    expect(worker.asked).toEqual([]);
    expect(device.get("unsent/message/m1")).toBe(held);
    expect(tab.get("draft/a")).toContain('"pending"');
    expect(drafts.recoverDraft("a", new Set())).toBeUndefined();
    page.dispatchEvent(new Event("online"));
    await vi.runAllTimersAsync();
    expect(worker.asked).toEqual([{ to: "a", id: "m1" }]);
    expect(onDevice()).toEqual([]);
    expect(tab.has("draft/a")).toBe(false);
  });

  it("keeps the original key when a replay is taken back after a lost receipt", async () => {
    device.set("unsent/message/m1", JSON.stringify({ ...message, at: 1, owner: "ada" }));
    worker.answers = [lost];
    outbox.sendWhatWaits();
    await vi.advanceTimersByTimeAsync(0);
    outbox.takeBack("m1");
    await vi.runAllTimersAsync();
    expect(worker.asked).toEqual([{ to: "a", id: "m1" }]);
    expect(drafts.storedDraft("a")).toEqual(["Hello"]);
    expect(drafts.retryDraft("a")).toEqual({ key: "m1", message: ["Hello"] });
    expect(drafts.recoverDraft("a", new Set(["m1"]))?.message).toEqual([]);
  });

  it("returns an interrupted upload just once, before later typing", () => {
    const written = ["Hello", { kind: "file" as const, id: "chip", label: "photo" }];
    const pending = [{ key: "m1", message: written }];
    tab.set("draft/a", JSON.stringify({ message: ["Later"], pending, isSaved: false }));
    device.set("unsent/message/m1", JSON.stringify({ ...message, written, at: 1, owner: "ada" }));
    outbox.sendWhatWaits();
    expect(drafts.recoverDraft("a", new Set())).toBeUndefined();
    expect(drafts.storedDraft("a")).toEqual([...written, "\n\n", "Later"]);
    expect(onDevice()).toEqual([]);
    expect(worker.asked).toEqual([]);
  });

  it("releases its lock while hidden, and undo ends that wait without a visibility change", async () => {
    let locked = false;
    vi.stubGlobal("navigator", {
      locks: {
        async request(_name: string, _options: { signal: AbortSignal }, work: () => Promise<void>) {
          locked = true;
          try {
            return await work();
          } finally {
            locked = false;
          }
        },
      },
    });
    worker.answers = [lost];
    const sent = post().catch(outbox.wasTakenBack);
    screen.visibilityState = "hidden";
    await vi.advanceTimersByTimeAsync(1000);
    expect(locked).toBe(false);
    expect(worker.asked).toHaveLength(1);
    outbox.takeBack("m1");
    await expect(sent).resolves.toBe(true);
    screen.visibilityState = "visible";
    screen.dispatchEvent(new Event("visibilitychange"));
    await vi.runAllTimersAsync();
    expect(worker.asked).toHaveLength(1);
  });

  it("keeps a same-key replacement in the set Stop checks when old callbacks finish", async () => {
    const first = new AbortController();
    const one = { key: "m1", text: "Hello" };
    const sent = sendInOrder("replaced", one, async () => {}, first.signal).catch(() => {});
    first.abort();
    const next = Promise.withResolvers<void>();
    const retried = sendInOrder("replaced", one, () => next.promise);
    await sent;
    const checked = vi.fn(async () => {});
    const stop = stopNow("replaced", async () => {}, checked);
    next.resolve();
    await Promise.all([stop, retried]);
    expect(checked).toHaveBeenCalledWith(["m1"]);
  });

  it("goes out when the app is opened again, and is not offered as a draft meanwhile", async () => {
    device.set("unsent/message/m1", JSON.stringify({ ...message, at: 1, owner: "ada" }));
    worker.answers = [lost];
    outbox.sendWhatWaits();
    expect(drafts.recoverDraft("a", new Set())).toBeUndefined();
    await vi.runAllTimersAsync();
    expect(worker.asked).toEqual([
      { to: "a", id: "m1" },
      { to: "a", id: "m1" },
    ]);
    expect(onDevice()).toEqual([]);
    expect(drafts.storedDraft("a")).toEqual([]);
  });

  it("is back in its chat when it is refused after the app was opened again", async () => {
    device.set("unsent/message/m1", JSON.stringify({ ...message, at: 1, owner: "ada" }));
    worker.answers = [new Error("That agent is gone.")];
    const refused = vi.fn<(problem: { text: string }) => void>();
    outbox.hearRefusals(refused);
    outbox.sendWhatWaits();
    await vi.runAllTimersAsync();
    expect(refused.mock.calls[0]?.[0].text).toContain("That agent is gone.");
    expect(drafts.storedDraft("a")).toEqual(["Hello"]);
  });

  it("leaves the device with the sign-in, and goes out in this tab after the next one", async () => {
    worker.answers = [signedOut];
    const sent = post();
    await vi.advanceTimersByTimeAsync(500);
    expect(waits).toHaveBeenCalledWith("Waiting until you sign in");
    drafts.forgetSavedDrafts("ada");
    expect(device.size).toBe(0);
    drafts.resumeDrafts("ada");
    await vi.runAllTimersAsync();
    await expect(sent).resolves.toMatchObject({ operationId: "m1" });
    expect(tab.has("unsent/message/m1")).toBe(false);
  });

  it("is not sent as another member who signs in", async () => {
    device.set("unsent/message/m1", JSON.stringify({ ...message, at: 1, owner: "ada" }));
    worker.identities = [{ owner: "grace" }];
    outbox.sendWhatWaits();
    await vi.runAllTimersAsync();
    expect(worker.asked).toEqual([]);
    expect(onDevice()).toEqual([]);
  });
});

describe("a draft without a connection", () => {
  it("is there again after the app was closed, until the Worker has it", async () => {
    const save = vi.spyOn(api, "keepDraft").mockRejectedValue(lost);
    drafts.storeDraft("a", ["Not sent yet"]);
    await vi.runAllTimersAsync();
    tab.clear();
    drafts.adoptUnsentDrafts();
    expect(drafts.storedDraft("a")).toEqual(["Not sent yet"]);
    save.mockResolvedValue({ count: 1 });
    drafts.saveDrafts();
    await vi.runAllTimersAsync();
    expect(device.size).toBe(0);
  });
});

async function openPage() {
  vi.resetModules();
  page = new EventTarget();
  vi.stubGlobal("window", page);
  const owner = await import("../web/owner.ts");
  const box = await import("../web/outbox.ts");
  const sending = await import("../web/sending.ts");
  const writing = await import("../web/draft.ts");
  return { owner, box, sending, writing };
}

describe("a send waiting for a picture", () => {
  const chip = { kind: "file" as const, id: "picked", label: "photo.png", type: "image/png" };
  const file = { id: "uploaded", name: "photo.jpg", contentType: "image/jpeg", size: 42 };
  const other = { ...file, id: "earlier" };
  const second = { ...chip, id: "second", file: other };
  const written = ["Hello", chip, second];
  const posted = { ...message, written, body: { ...body, steer: false, files: [other.id] } };

  it.each([0, 1000])(
    "keeps send order on reload when the picture arrives %i ms later",
    async (delay) => {
      const first = await openPage();
      first.box.hold(posted);
      first.box.hold({ ...message, key: "m2", body: { ...body, id: "m2" } });
      await vi.advanceTimersByTimeAsync(delay);
      first.box.hold({
        ...posted,
        written: ["Hello", { ...chip, file }, second],
        body: { ...posted.body, files: [file.id, other.id] },
      });
      // Storage.key() order is browser-defined: https://html.spec.whatwg.org/multipage/webstorage.html#the-storage-interface
      const name = "unsent/message/m1";
      const saved = device.get(name);
      if (saved === undefined) {
        throw new Error("Missing the first message");
      }
      device.delete(name);
      device.set(name, saved);
      const back = await openPage();
      back.box.sendWhatWaits();
      await vi.runAllTimersAsync();
      expect(worker.asked).toEqual([
        { to: "a", id: "m1" },
        { to: "a", id: "m2" },
      ]);
    },
  );

  it("replays a queued picture that finished uploading before sign-out, in file order", async () => {
    const first = await openPage();
    first.writing.keepWhileSent("a", written, "m1");
    first.box.hold(posted);
    first.writing.placeFile("a", chip.id, file);
    first.writing.forgetSavedDrafts("ada");
    const back = await openPage();
    back.writing.resumeDrafts("ada");
    const send = vi.spyOn(api, "send");
    back.box.sendWhatWaits();
    await vi.runAllTimersAsync();
    expect(send).toHaveBeenCalledExactlyOnceWith(
      "a",
      { ...posted.body, files: [file.id, other.id] },
      expect.any(AbortSignal),
    );
    expect(back.writing.storedDraft("a")).toEqual([]);
    expect(onDevice()).toEqual([]);
  });

  it("starts a new task whose picture arrived before the page went, under the request id of its files", async () => {
    const first = await openPage();
    const row = { task: "Hello", model: "test" };
    first.writing.keepWhileSent("new", written, "m1");
    first.box.hold({
      kind: "start",
      key: "m1",
      written,
      row,
      body: {
        ...row,
        thinking: "high",
        speed: "standard",
        files: [other.id],
        requestId: "new:m1:provisional",
        sendsDraft: true,
      },
    });
    first.writing.placeFile("new", chip.id, file);
    const back = await openPage();
    back.box.sendWhatWaits();
    vi.useRealTimers();
    await vi.waitFor(() => expect(worker.asked).toHaveLength(1));
    expect(worker.asked[0]?.id).toMatch(/^new:m1:[\d.]+$/);
    await vi.waitFor(() => expect(onDevice()).toEqual([]));
    expect(back.writing.storedDraft("new")).toEqual([]);
  });

  it.each([true, false])(
    "recovers an interrupted picture after losing the tab (Web Locks: %s)",
    async (available) => {
      const first = await openPage();
      first.writing.keepWhileSent("a", written, "m1");
      first.box.hold(posted);
      tab.clear();
      if (available) {
        vi.stubGlobal("navigator", { locks });
      }
      const back = await openPage();
      back.box.sendWhatWaits();
      back.box.sendWhatWaits();
      await locks.request("message/m1", () => {});
      await vi.runAllTimersAsync();
      expect(back.writing.storedDraft("a")).toEqual(written);
      expect(back.writing.retryDraft("a")?.key).toBe("m1");
      expect(worker.asked).toEqual([]);
      expect(onDevice()).toEqual([]);
    },
  );

  it("leaves another tab’s upload alone through hiding and completion", async () => {
    vi.stubGlobal("navigator", { locks });
    const first = await openPage();
    first.writing.keepWhileSent("a", written, "m1");
    first.box.hold(posted);
    const held = device.get("unsent/message/m1");
    screen.visibilityState = "hidden";
    screen.dispatchEvent(new Event("visibilitychange"));
    page.dispatchEvent(Object.assign(new Event("pagehide"), { persisted: true }));
    tab.clear();
    const otherTab = await openPage();
    otherTab.box.sendWhatWaits();
    try {
      expect((await locks.query()).held.some((lock) => lock.name === "message/m1")).toBe(true);
      expect(otherTab.writing.storedDraft("a")).toEqual([]);
      expect(device.get("unsent/message/m1")).toBe(held);
      first.box.hold({
        ...posted,
        written: ["Hello", { ...chip, file }, second],
        body: { ...posted.body, files: [file.id, other.id] },
      });
      await locks.request("message/m1", () => {});
      expect(otherTab.writing.storedDraft("a")).toEqual([]);
      expect(device.get("unsent/message/m1")).toContain(file.id);
      expect(worker.asked).toEqual([]);
    } finally {
      first.box.takeBack("m1");
    }
  });

  it("recovers once if the uploading tab disappears while another is already open", async () => {
    vi.stubGlobal("navigator", { locks });
    const first = await openPage();
    first.box.hold(posted);
    const otherTab = await openPage();
    otherTab.box.sendWhatWaits();
    otherTab.writing.storeDraft("a", ["Later"]);
    first.owner.forgetAll();
    await locks.request("message/m1", () => {});
    expect(otherTab.writing.storedDraft("a")).toEqual([...written, "\n\n", "Later"]);
    expect(onDevice()).toEqual([]);
    expect(worker.asked).toEqual([]);
  });

  it("does not recover a taken-back upload or steal a newer attempt under the same key", async () => {
    vi.stubGlobal("navigator", { locks });
    const first = await openPage();
    first.box.hold(posted);
    const otherTab = await openPage();
    otherTab.box.sendWhatWaits();
    first.box.takeBack("m1");
    const next = locks.request("message/m1", () => {});
    first.box.hold(posted);
    try {
      await next;
      expect(otherTab.writing.storedDraft("a")).toEqual([]);
      expect(onDevice()).toHaveLength(1);
    } finally {
      first.box.takeBack("m1");
    }
    await locks.request("message/m1", () => {});
    expect(otherTab.writing.storedDraft("a")).toEqual([]);
    expect(onDevice()).toEqual([]);
  });

  it("ignores a late upload lock when the writer changed before the storage event", async () => {
    vi.stubGlobal("navigator", { locks });
    const first = await openPage();
    first.owner.reserveSession("ada");
    first.box.hold(posted);
    const otherTab = await openPage();
    otherTab.owner.readDeviceSession();
    otherTab.box.sendWhatWaits();
    device.set(otherTab.owner.SESSION, JSON.stringify({ id: "next", owner: "grace" }));
    const newer = JSON.stringify({ ...posted, owner: "grace", at: 2 });
    device.set("unsent/message/m1", newer);
    first.owner.forgetAll();
    await locks.request("message/m1", () => {});
    expect(otherTab.writing.storedDraft("a")).toEqual([]);
    expect(device.get("unsent/message/m1")).toBe(newer);
    expect(worker.asked).toEqual([]);
  });
});

describe("the end of an owner's page", () => {
  it("ends a hidden wait and the queue behind it without sending, even after a wake", async () => {
    const { owner, box, sending } = await openPage();
    worker.answers = [lost];
    const signal = box.hold(message);
    const first = sending.sendInOrder(
      "a",
      { key: "m1", text: "Hello" },
      async () => {
        await box.sendHeld("m1", (attempt) => api.send("a", body, attempt), waits);
      },
      signal,
    );
    const deliver = vi.fn(async () => {});
    const second = sending.sendInOrder("a", { key: "m2", text: "Also" }, deliver);
    const results = Promise.allSettled([first, second]);
    screen.visibilityState = "hidden";
    await vi.advanceTimersByTimeAsync(1000);
    owner.forgetAll();
    expect(await results).toMatchObject([
      { status: "rejected", reason: { name: "SignedOut" } },
      { status: "rejected", reason: { name: "SignedOut" } },
    ]);
    box.letGo("m1");
    screen.visibilityState = "visible";
    screen.dispatchEvent(new Event("visibilitychange"));
    page.dispatchEvent(new Event("online"));
    await vi.runAllTimersAsync();
    expect(worker.asked).toHaveLength(1);
    expect(deliver).not.toHaveBeenCalled();
    expect(onDevice()).toHaveLength(1);
  });

  it.each(["message", "start", "say"])(
    "keeps the pending %s for the next page when the owner leaves",
    async (kind) => {
      const { owner, box } = await openPage();
      const identity = Promise.withResolvers<Awaited<ReturnType<typeof api.whoami>>>();
      const who = vi.spyOn(api, "whoami").mockReturnValueOnce(identity.promise);
      const row = { task: "Hello", model: "test" };
      const settings = {
        model: row.model,
        speed: "standard",
        thinking: "high",
        sendsDraft: true,
      } as const;
      const posted: Posted =
        kind === "message"
          ? message
          : kind === "start"
            ? {
                ...message,
                kind,
                row,
                body: { ...settings, files: [], task: row.task, requestId: "new:m1:1" },
              }
            : {
                ...message,
                kind: "say",
                row,
                body: { ...settings, files: [], text: row.task, key: message.key },
              };
      const held = JSON.stringify({ ...posted, owner: "ada", at: 1 });
      device.set("unsent/message/m1", held);
      const report = vi.fn();
      box.hearRefusals(report);
      box.sendWhatWaits();
      await vi.advanceTimersByTimeAsync(0);
      const key = kind === "message" ? "draft/a" : "draft/new";
      const pending = tab.get(key);
      expect(pending).toContain('"pending"');
      expect(who).toHaveBeenCalledOnce();
      owner.forgetAll();
      expect(who.mock.calls[0]?.[0]?.aborted).toBe(true);
      identity.resolve({ owner: "ada", role: "member", displayName: "Ada" });
      await vi.runAllTimersAsync();
      expect(worker.asked).toEqual([]);
      expect(report).not.toHaveBeenCalled();
      expect(tab.get(key)).toBe(pending);
      expect(device.get("unsent/message/m1")).toBe(held);
    },
  );
});
