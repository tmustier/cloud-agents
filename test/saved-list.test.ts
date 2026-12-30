import { afterEach, expect, it, vi } from "vite-plus/test";
import type { AgentRow } from "../clients/pi-roam/agent-row.ts";
import { updateRows } from "../clients/pi-roam/list-update.ts";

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
      list: { ...fresh, agents: [first, null, { name: "private" }] },
    }),
  );
  const reopened = await page();
  expect(reopened.storedList()).toEqual({ agents: [first], approvals: [], cursor: undefined });
  expect(reopened.takeListMiss()).toEqual({ why: "invalid rows", skipped: 2 });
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

it("reports only counts and category for a failed save and tries again on pagehide", async () => {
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
  tab.screen.dispatchEvent(new Event("pagehide"));
  expect((await page()).storedList()).toEqual(fresh);
});
