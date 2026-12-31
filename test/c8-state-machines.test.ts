import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import type { TimelineFile } from "../src/timeline.ts";
import type { SentPart } from "../src/say.ts";
import { SayingStore } from "../src/saying-store.ts";
import type { FileChip } from "../web/draft.ts";
import { nodeSql } from "./node-sql.ts";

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

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("starting.ts lifecycle and sign-out cleanup", () => {
  it("models pending -> confirmed / failed transitions and clears all state on departure", async () => {
    vi.resetModules();
    const tab = new Map<string, string>();
    const device = new Map<string, string>();
    vi.stubGlobal("sessionStorage", storageOf(tab));
    vi.stubGlobal("localStorage", storageOf(device));
    vi.stubGlobal("window", new EventTarget());

    const owner = await import("../web/owner.ts");
    const starting = await import("../web/starting.ts");

    const spokenStart = starting.beginStart({ task: "Spoken task", model: "m" }, true);
    expect(starting.startPhaseOf(spokenStart.id)).toMatchObject({
      state: "pending",
      spoken: true,
    });
    expect(starting.isSpoken(spokenStart.id)).toBe(true);

    spokenStart.asked("req-1");
    spokenStart.waits("Waiting for a connection", "k1");
    expect(starting.startPhaseOf(spokenStart.id)).toMatchObject({
      state: "pending",
      requestId: "req-1",
      waits: { why: "Waiting for a connection", key: "k1" },
    });

    spokenStart.confirm("agent-1");
    expect(starting.startPhaseOf(spokenStart.id)).toMatchObject({
      state: "confirmed",
      agentId: "agent-1",
      spoken: true,
      listed: false,
    });
    expect(spokenStart.agent()).toBe("agent-1");
    expect(starting.rowIdOf("agent-1")).toBe(spokenStart.id);
    expect(starting.isSpoken("agent-1")).toBe(true);

    // Terminal confirmed state ignores fail() and pending mutations.
    spokenStart.fail();
    spokenStart.waits("ignored", "k2");
    expect(starting.startPhaseOf(spokenStart.id)?.state).toBe("confirmed");
    expect(spokenStart.agent()).toBe("agent-1");

    const failedStart = starting.beginStart({ task: "Fails", model: "m" }, true);
    failedStart.fail();
    expect(starting.startPhaseOf(failedStart.id)).toEqual({ state: "failed", id: failedStart.id });
    expect(starting.isSpoken(failedStart.id)).toBe(false);
    // Terminal failed state ignores confirm().
    failedStart.confirm("agent-2");
    expect(starting.startPhaseOf(failedStart.id)?.state).toBe("failed");
    expect(failedStart.agent()).toBeUndefined();

    // Sign-out (onDeparture) clears starts, confirmed, firstIds, and spoken.
    owner.forgetAll();
    expect(starting.startPhaseOf(spokenStart.id)).toBeUndefined();
    expect(starting.startPhaseOf(failedStart.id)).toBeUndefined();
    expect(spokenStart.agent()).toBeUndefined();
    expect(starting.rowIdOf("agent-1")).toBe("agent-1");
    expect(starting.isSpoken(spokenStart.id)).toBe(false);
    expect(starting.isSpoken("agent-1")).toBe(false);
  });
});

describe("SayingStore lazy migration", () => {
  it("lazily normalizes legacy KV rows on read", () => {
    const sql = nodeSql();
    const store = new SayingStore(sql);
    const legacy = {
      said: { key: "k1", text: "do things", files: [], model: "a/b", modes: {} },
      parts: [
        { words: "first", files: [], to: { kind: "new" } },
        { words: "second", files: [], to: { kind: "thread", id: "t1" } },
        { words: "third", files: [], to: { kind: "new" } },
      ],
      sent: [
        {
          words: "first",
          files: 0,
          agent: { id: "a1", name: "First" },
          isNew: true,
          isTakenBack: false,
          moves: 0,
        },
        {
          words: "second",
          files: 1,
          agent: { id: "t1", name: "Thread 1" },
          isNew: false,
          isTakenBack: false,
          moves: 0,
        },
        {
          words: "third",
          files: 0,
          agent: { id: "stale", name: "Stale" },
          isNew: true,
          isTakenBack: true,
          moves: 1,
        },
      ],
    };
    sql.exec(
      "INSERT OR IGNORE INTO sayings (key, saying, created_at) VALUES (?, ?, ?)",
      "k1",
      JSON.stringify(legacy),
      1000,
    );
    const loaded = store.get("k1");
    expect(loaded?.sent).toEqual([
      { words: "first", files: 0, state: "created", agent: { id: "a1", name: "First" }, moves: 0 },
      {
        words: "second",
        files: 1,
        state: "existing",
        agent: { id: "t1", name: "Thread 1" },
        moves: 0,
      },
      { words: "third", files: 0, state: "retracted", moves: 1 },
    ]);
  });
});

describe("just-sent.ts generation tracking and refresh failure resilience", () => {
  it("tracks concurrent say dispatches by generation and preserves the provisional row if refresh fails", async () => {
    vi.resetModules();
    const tab = new Map<string, string>();
    const device = new Map<string, string>();
    vi.stubGlobal("sessionStorage", storageOf(tab));
    vi.stubGlobal("localStorage", storageOf(device));
    vi.stubGlobal("window", new EventTarget());

    const owner = await import("../web/owner.ts");
    const starting = await import("../web/starting.ts");
    const justSent = await import("../web/just-sent.ts");

    const shown1 = starting.beginStart({ task: "First", model: "m" });
    const shown2 = starting.beginStart({ task: "Second", model: "m" });
    const ask1 = Promise.withResolvers<ReadonlyArray<SentPart>>();
    const ask2 = Promise.withResolvers<ReadonlyArray<SentPart>>();

    const p1 = justSent.sendSaying(
      "k1",
      shown1,
      () => ask1.promise,
      async () => {
        throw new Error("list refresh offline");
      },
    );
    const p2 = justSent.sendSaying(
      "k2",
      shown2,
      () => ask2.promise,
      async () => {},
    );

    expect(justSent.sayDispatchOf(shown1.id)?.state).toBe("sending");
    expect(justSent.sayDispatchOf(shown2.id)?.state).toBe("sending");

    // Second dispatch fails; first dispatch stays intact and is not clobbered.
    ask2.reject(new Error("boom"));
    await expect(p2).rejects.toThrow("boom");
    expect(justSent.sayDispatchOf(shown2.id)?.state).toBe("failed");
    expect(starting.startPhaseOf(shown2.id)?.state).toBe("failed");
    expect(justSent.sayDispatchOf(shown1.id)?.state).toBe("sending");

    // First dispatch succeeds with two parts (so shown1 is not confirmed to a single agent),
    // and refresh() rejects — provisional row shown1 must NOT be dropped via shown.fail()!
    const parts1: ReadonlyArray<SentPart> = [
      { words: "Part A", files: 0, state: "existing", agent: { id: "a", name: "A" } },
      { words: "Part B", files: 0, state: "existing", agent: { id: "b", name: "B" } },
    ];
    ask1.resolve(parts1);
    await expect(p1).resolves.toEqual(parts1);
    expect(justSent.sayDispatchOf(shown1.id)).toMatchObject({ state: "sorted", parts: parts1 });
    expect(starting.startPhaseOf(shown1.id)?.state).toBe("pending");

    // Sign-out clears tracked dispatches.
    owner.forgetAll();
    expect(justSent.sayDispatchOf(shown1.id)).toBeUndefined();
    expect(justSent.sayDispatchOf(shown2.id)).toBeUndefined();
  });
});

describe("uploads.ts stable-ID Undo restore", () => {
  it("restores a removed upload by stable chip id even when the restored chip is a new object clone", async () => {
    vi.resetModules();
    vi.stubGlobal("localStorage", storageOf(new Map()));
    vi.stubGlobal("sessionStorage", storageOf(new Map()));
    const { api } = await import("../web/api.ts");
    const uploads = await import("../web/uploads.ts");

    const source = new File(["img"], "pic.gif", { type: "image/gif" });
    const received: TimelineFile = {
      id: "remote-1",
      name: "pic.gif",
      contentType: "image/gif",
      size: source.size,
    };
    const original: FileChip = {
      kind: "file",
      id: "upload-1",
      label: "pic.gif",
      type: "image/gif",
    };
    vi.spyOn(api, "upload")
      .mockRejectedValueOnce(new Error("Offline"))
      .mockResolvedValueOnce(received);

    await expect(
      uploads.startUpload(original, source, { draft: "chat-1", to: undefined }),
    ).rejects.toThrow("Offline");
    expect(uploads.uploadPhaseOf("upload-1")?.state).toBe("failed");

    uploads.stopUpload(original);
    expect(uploads.uploadPhaseOf("upload-1")?.state).toBe("removed");

    // Restore using a brand-new cloned FileChip object with the same stable id.
    const cloned: FileChip = { ...original };
    uploads.restoreUploads([cloned]);
    expect(uploads.uploadPhaseOf("upload-1")?.state).toBe("failed");

    uploads.retryUpload(cloned);
    expect(await uploads.arrivedIds([cloned])).toEqual(["remote-1"]);
    expect(uploads.uploadPhaseOf("upload-1")).toEqual({
      state: "uploaded",
      id: "upload-1",
      file: received,
    });
  });
});

describe("sending.ts, outbox.ts, and draft.ts explicit phase transitions", () => {
  it("tracks SendPhase transitions (queued -> delivering -> waiting -> delivered)", async () => {
    vi.resetModules();
    vi.useFakeTimers();
    vi.stubGlobal("sessionStorage", storageOf(new Map()));
    vi.stubGlobal("localStorage", storageOf(new Map()));
    vi.stubGlobal("window", new EventTarget());

    const sending = await import("../web/sending.ts");
    const firstGate = Promise.withResolvers<void>();
    const secondGate = Promise.withResolvers<void>();
    let setWait: ((why: string) => void) | undefined;

    const p1 = sending.sendInOrder("c1", { key: "k1", text: "One" }, (waits) => {
      setWait = waits;
      return firstGate.promise;
    });
    const p2 = sending.sendInOrder("c1", { key: "k2", text: "Two" }, () => secondGate.promise);

    await vi.advanceTimersByTimeAsync(0);
    expect(sending.sendPhasesOf("c1").map((p) => p.state)).toEqual(["delivering", "queued"]);

    setWait?.("Waiting for a connection");
    expect(sending.sendPhasesOf("c1")[0]).toMatchObject({
      state: "waiting",
      why: "Waiting for a connection",
    });

    firstGate.resolve();
    await p1;
    await vi.advanceTimersByTimeAsync(0);
    expect(sending.sendPhasesOf("c1").map((p) => p.state)).toEqual(["delivered", "delivering"]);

    secondGate.resolve();
    await p2;
    expect(sending.sendPhasesOf("c1").map((p) => p.state)).toEqual(["delivered", "delivered"]);

    await vi.runAllTimersAsync();
    expect(sending.sendPhasesOf("c1")).toEqual([]);
  });

  it("tracks DraftSyncPhase transitions (local -> saving -> held -> synced -> conflict)", async () => {
    vi.resetModules();
    vi.useFakeTimers();
    vi.stubGlobal("sessionStorage", storageOf(new Map()));
    vi.stubGlobal("localStorage", storageOf(new Map()));
    vi.stubGlobal("window", new EventTarget());

    const { api } = await import("../web/api.ts");
    const drafts = await import("../web/draft.ts");

    const saveGate = Promise.withResolvers<{ count: number }>();
    const keepDraft = vi.spyOn(api, "keepDraft").mockReturnValueOnce(saveGate.promise);

    expect(drafts.draftSyncPhaseOf("d1")).toEqual({ state: "synced", revision: "" });

    drafts.storeDraft("d1", ["Hello"]);
    expect(drafts.draftSyncPhaseOf("d1")).toEqual({ state: "local" });

    drafts.saveDrafts();
    expect(drafts.draftSyncPhaseOf("d1")).toEqual({ state: "saving" });

    // Holding a draft while saving waits for the save to finish, then stays held.
    const holding = drafts.holdDraft("d1");
    expect(drafts.draftSyncPhaseOf("d1")).toEqual({ state: "held", holds: 1 });
    saveGate.resolve({ count: 1 });
    const release = await holding;
    expect(drafts.draftSyncPhaseOf("d1")).toEqual({ state: "held", holds: 1 });

    release();
    expect(drafts.draftSyncPhaseOf("d1")).toMatchObject({ state: "synced" });

    // Another save returning count: 2 transitions to conflict.
    keepDraft.mockResolvedValueOnce({ count: 2 });
    drafts.storeDraft("d1", ["Hello again"]);
    await vi.runAllTimersAsync();
    expect(drafts.draftSyncPhaseOf("d1")).toEqual({ state: "conflict", copies: 2 });
  });

  it("tracks OutboxPhase transitions (uploading -> held -> sending -> waiting -> retracted)", async () => {
    vi.resetModules();
    vi.useFakeTimers();
    vi.stubGlobal("sessionStorage", storageOf(new Map()));
    vi.stubGlobal("localStorage", storageOf(new Map()));
    vi.stubGlobal("window", new EventTarget());
    vi.stubGlobal(
      "document",
      Object.assign(new EventTarget(), { visibilityState: "visible", querySelector: () => null }),
    );
    vi.stubGlobal("navigator", {});

    const owner = await import("../web/owner.ts");
    owner.reserveSession("ada");
    const outbox = await import("../web/outbox.ts");
    const chip: FileChip = { kind: "file", id: "f1", label: "a.png", type: "image/png" };
    const body = { text: "Hi", files: [], steer: true, id: "o1" };

    outbox.hold({ kind: "message", key: "o1", agent: "a", written: ["Hi", chip], body });
    expect(outbox.outboxPhaseOf("o1")).toEqual({ state: "uploading" });

    outbox.hold({ kind: "message", key: "o1", agent: "a", written: ["Hi"], body });
    expect(outbox.outboxPhaseOf("o1")).toEqual({ state: "held" });

    const sent = outbox
      .sendHeld(
        "o1",
        async () => {
          expect(outbox.outboxPhaseOf("o1")).toEqual({ state: "sending" });
          throw new TypeError("offline");
        },
        () => {},
      )
      .catch(outbox.wasTakenBack);

    await vi.advanceTimersByTimeAsync(10);
    expect(outbox.outboxPhaseOf("o1")).toEqual({
      state: "waiting",
      why: "Waiting for a connection",
    });

    outbox.takeBack("o1");
    await expect(sent).resolves.toBe(true);
    expect(outbox.outboxPhaseOf("o1")).toBeUndefined();
  });
});
