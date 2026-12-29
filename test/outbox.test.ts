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
const page = new EventTarget();
vi.stubGlobal("window", page);
vi.stubGlobal("document", Object.assign(new EventTarget(), { visibilityState: "visible" }));
// Node has locks of its own.
vi.stubGlobal("navigator", {});

const signedOut = Object.assign(new Error("You're signed out."), { name: "SignedOut" });
const lost = new TypeError("Load failed");
const worker = {
  answers: [] as Array<Error | object>,
  asked: [] as Array<{ to: string; id: string }>,
  owner: "ada",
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
    whoami: async () => ({ owner: worker.owner }),
    send: (agent: string, { id }: { id: string }) => answer(agent, id),
    start: ({ requestId }: { requestId: string }) => answer("new", requestId),
  },
}));
vi.mock("../web/hooks.ts", () => ({
  problemOf: (error: Error) => ({ text: error.message, signedOut: false }),
  untilVisible: async () => {},
}));
vi.mock("../web/kept.ts", () => ({ storedWorkspace: () => ({ me: { owner: "ada" } }) }));

const { api } = await import("../web/api.ts");
const drafts = await import("../web/draft.ts");
const outbox = await import("../web/outbox.ts");
const { sendInOrder } = await import("../web/sending.ts");

const body = { text: "Hello", files: [], steer: true, id: "m1" };
const message = { kind: "message" as const, key: "m1", agent: "a", written: ["Hello"], body };
const waits = vi.fn<(why: string) => void>();
const post = () => {
  outbox.hold(message);
  return outbox.sendHeld("m1", () => api.send("a", body), waits);
};
const onDevice = () => [...device.keys()].filter((name) => name.startsWith("unsent/message/"));

beforeEach(() => {
  vi.useFakeTimers();
  tab.clear();
  device.clear();
  waits.mockClear();
  Object.assign(worker, { answers: [], asked: [], owner: "ada" });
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
    drafts.forgetSavedDrafts();
    expect(device.size).toBe(0);
    await vi.runAllTimersAsync();
    await expect(sent).resolves.toMatchObject({ operationId: "m1" });
    expect(tab.has("unsent/message/m1")).toBe(false);
  });

  it("is not sent as another member who signs in", async () => {
    device.set("unsent/message/m1", JSON.stringify({ ...message, at: 1, owner: "ada" }));
    worker.owner = "grace";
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
