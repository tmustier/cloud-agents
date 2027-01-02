import { afterEach, expect, it, vi } from "vite-plus/test";
import type { AgentRow } from "../clients/pi-roam/shared/agent-row.ts";
import { updateRows } from "../clients/pi-roam/shared/list-update.ts";
import { IDLE } from "../src/timeline.ts";

const first: AgentRow = {
  id: "first",
  name: "First",
  task: "task",
  model: "test",
  status: "idle",
  pendingApprovals: 0,
  usageCost: 0,
  createdAt: 20,
  updatedAt: 20,
};
const other: AgentRow = { ...first, id: "other", createdAt: 10, access: "view" };
const before = [first, other];

it("keeps unchanged rows by identity, including when the old Worker replies with a full list", () => {
  expect(updateRows(before, { agents: [], delta: true })).toBe(before);
  expect(updateRows(before, { agents: structuredClone(before) })).toBe(before);
  const after = updateRows(before, { agents: [{ ...other, status: "running" }], delta: true });
  expect(after[0]).toBe(first);
  expect(after[1]?.status).toBe("running");
  expect(updateRows(before, { agents: [], delta: true, removed: ["other"] })).toEqual([first]);
  expect(
    updateRows(before, {
      agents: [{ ...first, id: "latest", createdAt: 40 }],
      delta: true,
      replaceShared: true,
    }),
  ).toEqual([{ ...first, id: "latest", createdAt: 40 }, first]);
  expect(updateRows(after, { agents: [first] })).toEqual([first]);
});

const device = new Map<string, string>();
const storage = {
  get length() {
    return device.size;
  },
  key: (i: number) => [...device.keys()][i] ?? null,
  setItem: vi.fn((key: string, value: string) => void device.set(key, value)),
  getItem: (key: string) => device.get(key) ?? null,
  removeItem: (key: string) => void device.delete(key),
};
const fresh = { agents: before, approvals: [], cursor: "fresh" };
async function page(boot?: typeof fresh & { workspace?: { me: { owner: string } } }) {
  vi.resetModules();
  vi.stubGlobal("localStorage", storage);
  vi.stubGlobal("sessionStorage", storage);
  const screen = new EventTarget();
  vi.stubGlobal("window", screen);
  const doc = Object.assign(new EventTarget(), {
    visibilityState: "visible",
    querySelector: () =>
      boot === undefined ? null : { textContent: JSON.stringify(boot), remove() {} },
  });
  vi.stubGlobal("document", doc);
  const kept = await import("../web/kept.ts");
  return {
    ...kept,
    screen,
    show: () => {
      doc.visibilityState = "visible";
      doc.dispatchEvent(new Event("visibilitychange"));
    },
    hide: () => {
      doc.visibilityState = "hidden";
      doc.dispatchEvent(new Event("visibilitychange"));
    },
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
  device.clear();
  storage.setItem.mockClear();
});

it("saves one snapshot with its cursor when hidden, not once per poll, then drops it on sign-out", async () => {
  const tab = await page(fresh);
  expect(tab.storedList()).toEqual(fresh);
  storage.setItem.mockClear();
  const next = { ...fresh, agents: [first], cursor: "next" };
  tab.storeList(next);
  expect(storage.setItem).not.toHaveBeenCalled();
  tab.hide();
  tab.screen.dispatchEvent(new Event("pagehide"));
  expect(storage.setItem.mock.calls.map(([key]) => key)).toEqual([
    "kept/list/2",
    "kept/list-saved-at",
  ]);
  const reopened = await page();
  expect(reopened.storedList()).toEqual(next);
  reopened.storeList(fresh);
  reopened.forgetAll();
  reopened.hide();
  expect(reopened.storedList()).toBeUndefined();
  expect((await page()).storedList()).toBeUndefined();
});

it("flushes the last chat on disconnection or the end of a hidden call and cancels pending saves", async () => {
  const tab = await page(fresh);
  tab.storedList();
  const { isReading, readDuringCall } = await import("../web/reading.ts");
  const chat = tab.chatFrom({ entries: [{ id: 1, role: "user", parts: [] }], live: IDLE });
  vi.useFakeTimers();
  try {
    tab.keep("first", chat);
    expect(vi.getTimerCount()).toBe(1);
    tab.screen.dispatchEvent(new Event("offline"));
    expect(device.has("kept/chat/first")).toBe(true);
    expect(vi.getTimerCount()).toBe(0);

    const call = new AbortController();
    readDuringCall(call.signal);
    tab.hide();
    expect(isReading(true)).toBe(false);
    tab.screen.dispatchEvent(new Event("online"));
    expect(isReading()).toBe(false);
    expect(isReading(true)).toBe(true);
    tab.keep("second", chat);
    expect(vi.getTimerCount()).toBe(1);
    call.abort();
    expect(device.has("kept/chat/second")).toBe(true);
    expect(vi.getTimerCount()).toBe(0);

    const next = new AbortController();
    readDuringCall(next.signal);
    tab.keep("third", chat);
    expect(vi.getTimerCount()).toBe(1);
    tab.forgetAll();
    next.abort();
    expect(isReading(true)).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
    expect(device.size).toBe(0);
  } finally {
    vi.useRealTimers();
  }
});

it("reads legacy rows without a cursor, and a full device doesn't displace live boot rows", async () => {
  device.set("kept/signed-in-at", String(Date.now()));
  device.set("kept/agents/2", JSON.stringify([first]));
  const old = await page();
  expect(old.storedList()).toEqual({
    agents: [first],
    approvals: [],
    cursor: undefined,
  });
  old.screen.dispatchEvent(new Event("pagehide"));
  expect((await page()).storedList()?.agents).toEqual([first]);
  const tab = await page(fresh);
  storage.setItem.mockImplementationOnce(() => {
    throw new Error("full");
  });
  expect(tab.storedList()).toEqual(fresh);
  expect(tab.wasBootedFresh()).toBe(true);
});

it("rejects a hidden tab's writes after sign-out or a switch to another owner", async () => {
  const alice = await page({ ...fresh, workspace: { me: { owner: "alice" } } });
  alice.storedList();
  (await page()).forgetAll();
  alice.screen.dispatchEvent(new Event("pagehide"));
  expect(device.size).toBe(0);
  const bob = await page({
    ...fresh,
    agents: [{ ...first, id: "bob" }],
    cursor: "bob:0/1",
    workspace: { me: { owner: "bob" } },
  });
  bob.storedList();
  alice.screen.dispatchEvent(new Event("pagehide"));
  expect((await page()).storedList()).toBeUndefined();
  bob.screen.dispatchEvent(new Event("pagehide"));
  alice.storeList(fresh);
  alice.screen.dispatchEvent(new Event("pagehide"));
  expect((await page()).storedList()?.cursor).toBe("bob:0/1");
  const switched = await page({ ...fresh, workspace: { me: { owner: "alice" } } });
  expect(switched.storedList()?.cursor).toBe("fresh");
  expect((await page()).storedList()).toBeUndefined();
});

it("ignores a first request in flight across sign-out, even without a boot or a previous session", async () => {
  const tab = await page();
  tab.storedList();
  (await page({ ...fresh, workspace: { me: { owner: "alice" } } })).storedList();
  (await page()).forgetAll();
  tab.noteSignedIn("alice");
  tab.storeList(fresh);
  tab.screen.dispatchEvent(new Event("pagehide"));
  expect(device.size).toBe(0);
  expect((await page()).storedList()).toBeUndefined();
});

it("doesn't let the last tab to hide displace a later answer already saved", async () => {
  const workspace = { me: { owner: "alice" } };
  const old = await page({ ...fresh, workspace });
  old.storedList();
  const clock = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 1);
  try {
    const recent = await page({ ...fresh, cursor: "later", workspace });
    recent.storedList();
    recent.screen.dispatchEvent(new Event("pagehide"));
    old.screen.dispatchEvent(new Event("pagehide"));
    expect((await page()).storedList()?.cursor).toBe("later");
  } finally {
    clock.mockRestore();
  }
});

it("invalidates in-memory rows and pending reads without clearing the new tab's device data", async () => {
  for (const byEvent of [true, false]) {
    const a = await page({ ...fresh, workspace: { me: { owner: "alice" } } });
    a.storedList();
    const reset = vi.fn();
    a.onForget(reset);
    const b = await page({ ...fresh, cursor: "bob", workspace: { me: { owner: "bob" } } });
    b.storedList();
    b.screen.dispatchEvent(new Event("pagehide"));
    if (byEvent) {
      a.screen.dispatchEvent(Object.assign(new Event("storage"), { key: "kept/list-session" }));
    } else {
      expect(a.stillSignedInHere()).toBe(false);
    }
    expect(reset).toHaveBeenCalledTimes(1);
    expect(a.storedList()).toBeUndefined();
    expect((await page()).storedList()?.cursor).toBe("bob");
  }
});

it("keeps the good rows while repairing a damaged device or bootstrap list without a cursor", async () => {
  const tab = await page(fresh);
  tab.storedList();
  tab.hide();
  const session = JSON.parse(device.get("kept/list-session") ?? "null");
  device.set(
    "kept/list/2",
    JSON.stringify({
      session: session.id,
      list: { ...fresh, agents: [first, null, { name: "private" }], approvals: [null] },
    }),
  );
  const reopened = await page();
  expect(reopened.storedList()).toEqual({ agents: [first], approvals: [], cursor: undefined });
  expect(reopened.takeListMiss()).toEqual({ why: "invalid rows", skipped: 3 });
  expect(reopened.takeListMiss()).toBeUndefined();
  const damaged = await page({ ...fresh, agents: [first, { ...other, createdAt: Number.NaN }] });
  expect(damaged.storedList()?.agents).toEqual([first]);
  expect(damaged.storedList()?.cursor).toBeUndefined();
  expect(damaged.wasBootedFresh()).toBe(false);
});

it("makes room for the list only on quota, oldest chat first, never a draft or queued message", async () => {
  const tab = await page(fresh);
  tab.storedList();
  device.set("kept/chats/1", JSON.stringify(["older", "newer"]));
  device.set("kept/chat/older", "old");
  device.set("kept/chat/newer", "new");
  device.set("draft/me", "draft");
  device.set("unsent/me", "waiting");
  storage.setItem.withImplementation((key, value) => {
    if (key === "kept/list/2" && device.has("kept/chat/older")) {
      throw new DOMException("", "QuotaExceededError");
    }
    device.set(key, value);
  }, tab.hide);
  expect(device.has("kept/chat/older")).toBe(false);
  expect(device.get("kept/chats/1")).toBe('["newer"]');
  expect(device.get("kept/chat/newer")).toBe("new");
  expect(device.get("draft/me")).toBe("draft");
  expect(device.get("unsent/me")).toBe("waiting");
  expect((await page()).storedList()).toEqual(fresh);
});

it("retries a quota-blocked migration without the previous list taking space twice", async () => {
  const tab = await page(fresh);
  tab.storedList();
  const session = JSON.parse(device.get("kept/list-session") ?? "null");
  device.set("kept/list/1", JSON.stringify({ session: session.id, list: fresh }));
  device.set("kept/chat/a", "keep");
  device.set("kept/chats/1", '["a"]');
  const reopened = await page();
  expect(reopened.storedList()).toEqual(fresh);
  storage.setItem.withImplementation((key, value) => {
    if (key === "kept/list/2" && device.has("kept/list/1")) {
      throw new DOMException("", "QuotaExceededError");
    }
    device.set(key, value);
  }, reopened.hide);
  expect(device.has("kept/list/1")).toBe(false);
  expect(device.get("kept/chat/a")).toBe("keep");
  expect((await page()).storedList()).toEqual(fresh);
});

it("reports only counts and category for a failed save and tries again on the next departure", async () => {
  const tab = await page();
  expect(tab.storedList()).toBeUndefined();
  expect(tab.takeListMiss()).toEqual({ why: "absent" });
  tab.noteSignedIn("alice");
  const { hearNotes } = await import("../web/note.ts");
  const event = vi.fn();
  hearNotes(event);
  tab.storeList(fresh);
  storage.setItem.mockImplementationOnce(() => {
    throw new DOMException("private", "SecurityError");
  });
  tab.hide();
  expect(event.mock.calls).toEqual([
    ["list save failed", { why: "storage", rows: 2, chars: expect.any(Number) }],
  ]);
  tab.show();
  tab.screen.dispatchEvent(new Event("pagehide"));
  expect((await page()).storedList()).toEqual(fresh);
});

it("resumes from the complete committed tail, not from a trimmed phone copy or an old warmed request", async () => {
  const one = { id: 1, role: "user" as const, parts: [] };
  const two = { ...one, id: 2 };
  const active = {
    entries: [one, two],
    revision: "r+2",
    live: { ...IDLE, busy: true, partial: [{ type: "text" as const, text: "Not committed" }] },
  };
  const tab = await page(fresh);
  tab.storedList();
  tab.keep("all", tab.chatFrom(active), 1, "now");
  tab.keep(
    "trimmed",
    tab.chatFrom({
      ...active,
      entries: [
        { ...one, role: "assistant", parts: [{ type: "text", text: "x".repeat(100_000) }] },
        two,
      ],
    }),
    1,
    "now",
  );
  const next = await page();
  const saved = next.kept("all")?.timeline;
  expect(saved?.revision).toBe("r+2");
  expect(saved?.live.partial).toEqual(active.live.partial);
  expect(next.kept("trimmed")?.timeline).toEqual({ entries: [two], earlier: 1, live: saved?.live });
  const calls: Array<string> = [];
  const pending = Promise.withResolvers<Response>();
  vi.stubGlobal("fetch", (url: string) => {
    calls.push(url);
    return pending.promise;
  });
  next.warmStream("all");
  const warm = next.claimWarmStream("all", saved);
  expect(warm).toBeDefined();
  warm?.controller.abort();
  next.warmStream("all");
  expect(
    next.claimWarmStream("all", { ...active, entries: [...active.entries, { ...two, id: 3 }] }),
  ).toBeUndefined();
  expect(calls[0]).toBe("/api/agents/all/stream?deltas=1&steps=brief&after=2&revision=r%2B2");
  const refreshing = next.fetchAhead("all", 2);
  expect(calls.at(-1)).toBe("/api/agents/all/snapshot?steps=brief&after=2&revision=r%2B2");
  next.keep(
    "all",
    next.chatFrom({ ...active, entries: [...active.entries, { ...two, id: 3 }] }),
    3,
    "now",
  );
  pending.resolve(
    Response.json({ type: "snapshot", after: 2, revision: "r+2", entries: [], live: IDLE }),
  );
  await refreshing;
  expect(next.kept("all")?.timeline.entries.at(-1)?.id).toBe(3);
});

it("does not write a chat that first arrives after sign-out, even if the response is already in flight", async () => {
  const tab = await page(fresh);
  tab.storedList();
  const pending = Promise.withResolvers<Response>();
  const called = vi.fn((_url: string, _init: RequestInit) => pending.promise);
  vi.stubGlobal("fetch", called);
  const reading = tab.fetchAhead("new");
  const request = called.mock.calls.at(0)?.[1];
  tab.forgetAll();
  pending.resolve(
    Response.json({
      type: "snapshot",
      revision: "r",
      entries: [{ id: 1, role: "user", parts: [] }],
      live: IDLE,
    }),
  );
  await reading;
  expect(tab.kept("new")).toBeUndefined();
  expect(device.size).toBe(0);
  expect(request?.signal?.aborted).toBe(true);
});

const snapshotOf = (revision: string) =>
  Response.json({
    type: "snapshot",
    revision,
    entries: [{ id: 1, role: "user", parts: [] }],
    live: IDLE,
  });

it("retires pending snapshots and unclaimed streams without clearing a later visit's reads", async () => {
  const tab = await page(fresh);
  tab.storedList();
  const old = Promise.withResolvers<Response>();
  const back = Promise.withResolvers<Response>();
  const called = vi.fn((_path: string, _init: RequestInit) => old.promise);
  vi.stubGlobal("fetch", called);
  const before = tab.fetchAhead("late");
  tab.warmStream("late");
  expect(called).toHaveBeenCalledTimes(2);
  tab.screen.dispatchEvent(new Event("offline"));
  expect(called.mock.calls.every(([, init]) => init.signal?.aborted)).toBe(true);
  expect(tab.claimWarmStream("late")).toBeUndefined();
  tab.warmStream("away");
  await tab.fetchAhead("away");
  expect(called).toHaveBeenCalledTimes(2);
  tab.screen.dispatchEvent(new Event("online"));
  called.mockImplementation(() => back.promise);
  const resumed = tab.fetchAhead("late");
  old.resolve(snapshotOf("old"));
  await before;
  expect(tab.kept("late")).toBeUndefined();
  const repeated = tab.fetchAhead("late");
  expect(called).toHaveBeenCalledTimes(3);
  back.resolve(snapshotOf("resumed"));
  await Promise.all([resumed, repeated]);
  expect(tab.kept("late")?.timeline.revision).toBe("resumed");
  tab.hide();
  tab.warmStream("away");
  await tab.fetchAhead("away");
  expect(called).toHaveBeenCalledTimes(3);
});

it("forgets a retained cursor and a pending chat when the same tab changes owner", async () => {
  const tab = await page({ ...fresh, workspace: { me: { owner: "alice" } } });
  tab.storedList();
  const old = { entries: [{ id: 1, role: "user" as const, parts: [] }], revision: "r", live: IDLE };
  tab.keep("open", tab.chatFrom(old), 1, "now");
  const pending = Promise.withResolvers<Response>();
  vi.stubGlobal("fetch", () => pending.promise);
  const reading = tab.fetchAhead("next");
  tab.noteSignedIn("bob");
  pending.resolve(Response.json({ type: "snapshot", ...old }));
  await reading;
  expect(tab.kept("open")).toBeUndefined();
  expect(tab.kept("next")).toBeUndefined();
  expect((await page()).kept("next")).toBeUndefined();
});

it("hands off a stream warmed on touch-down and aborts superseded ones", async () => {
  const { warmStream, claimWarmStream, forgetAll } = await page(fresh);
  vi.stubGlobal("fetch", () => new Promise(() => {}));
  warmStream("w1");
  const first = claimWarmStream("w1");
  expect(first?.id).toBe("w1");
  expect(claimWarmStream("w1")).toBeUndefined();
  first?.controller.abort();

  warmStream("w2");
  warmStream("w3");
  expect(claimWarmStream("w2")).toBeUndefined();
  const third = claimWarmStream("w3");
  expect(third?.id).toBe("w3");
  third?.controller.abort();

  warmStream("w4");
  forgetAll();
  expect(claimWarmStream("w4")).toBeUndefined();
});

it("does not re-fetch a working agent among the likeliest six at each tool step", async () => {
  const { fetchAhead, forgetAll } = await page(fresh);
  const { api } = await import("../web/api.ts");
  const { chatsAhead } = await import("../web/chats-ahead.ts");
  const id = "working-likely-unique";
  const agent = (more: Partial<AgentRow>): AgentRow => ({ ...first, id, ...more });
  const snapshot = vi.spyOn(api, "snapshot").mockResolvedValue({
    type: "snapshot",
    entries: [],
    live: IDLE,
  });
  try {
    const fetchAll = async (agents: ReadonlyArray<AgentRow>) => {
      for (const wanted of chatsAhead(agents, undefined, [id])) {
        await fetchAhead(wanted.id, wanted.updatedAt, wanted.isPersisted);
      }
    };

    await fetchAll([agent({ status: "running", askedAt: 100, updatedAt: 101 })]);
    await fetchAll([agent({ status: "running", askedAt: 100, updatedAt: 102 })]);
    await fetchAll([agent({ status: "running", askedAt: 100, updatedAt: 103 })]);
    expect(snapshot).toHaveBeenCalledTimes(1);

    await fetchAll([agent({ status: "running", askedAt: 200, updatedAt: 201 })]);
    expect(snapshot).toHaveBeenCalledTimes(2);

    await fetchAll([agent({ status: "idle", askedAt: 200, updatedAt: 205 })]);
    expect(snapshot).toHaveBeenCalledTimes(3);
  } finally {
    snapshot.mockRestore();
    forgetAll();
  }
});

it("shortens older workers' long tasks on disk while retaining the matching cursor", async () => {
  const full = { ...fresh, agents: [{ ...first, task: "a".repeat(1000) }] };
  const tab = await page(full);
  expect(tab.storedList()).toEqual(full);
  tab.hide();
  const saved = (await page()).storedList();
  expect(saved?.cursor).toBe("fresh");
  expect(saved?.agents[0]).toMatchObject({
    task: "a".repeat(300),
    taskVersion: expect.any(Number),
  });
});

it("binds an old list immediately on an offline first opening", async () => {
  vi.stubGlobal("navigator", { onLine: false });
  device.set("kept/signed-in-at", String(Date.now()));
  device.set("kept/agents/2", JSON.stringify([first]));
  const tab = await page();
  expect(tab.storedList()?.agents).toEqual([first]);
  expect((await page()).storedList()?.agents).toEqual([first]);
});

it("leaves the prior list and chats in place if a growing list cannot fit even alone", async () => {
  const tab = await page(fresh);
  tab.storedList();
  const session = JSON.parse(device.get("kept/list-session") ?? "null");
  const old = JSON.stringify({ session: session.id, list: fresh });
  device.set("kept/list/1", old);
  device.set("kept/chat/a", "saved");
  device.set("kept/chats/1", '["a"]');
  storage.setItem.withImplementation((key, value) => {
    if (key === "kept/list/2") {
      throw new DOMException("", "QuotaExceededError");
    }
    device.set(key, value);
  }, tab.hide);
  expect(device.get("kept/list/1")).toBe(old);
  expect(device.get("kept/chat/a")).toBe("saved");
  expect(device.get("kept/chats/1")).toBe('["a"]');
});
