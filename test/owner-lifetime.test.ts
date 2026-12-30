import { afterEach, expect, it, vi } from "vite-plus/test";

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

let device = storage();
let tab = storage();
const workspaceOf = (owner: string) => ({ me: { owner }, members: [] });
const snapshot = {
  type: "snapshot",
  entries: [],
  live: { busy: false, partial: [], tools: [], queued: [] },
};
async function open(owner?: string, withWorkspace = true) {
  vi.resetModules();
  vi.stubGlobal("localStorage", device);
  vi.stubGlobal("sessionStorage", tab);
  const screen = new EventTarget();
  vi.stubGlobal("window", screen);
  const doc = Object.assign(new EventTarget(), {
    visibilityState: "visible",
    querySelector: () =>
      owner === undefined
        ? null
        : {
            textContent: JSON.stringify({
              agents: [],
              approvals: [],
              ...(withWorkspace && { workspace: workspaceOf(owner) }),
              chat: { id: "first", snapshot },
            }),
            remove() {},
          },
  });
  vi.stubGlobal("document", doc);
  const kept = await import("../web/kept.ts");
  const drafts = await import("../web/draft.ts");
  const unsent = await import("../web/unsent.ts");
  const { api } = await import("../web/api.ts");
  kept.storedList();
  return { kept, drafts, unsent, api, screen };
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  device = storage();
  tab = storage();
});

it("ends the stream and rejects a late body when another read finds the owner signed out", async () => {
  const { kept, api } = await open("ada");
  const slow = Promise.withResolvers<Response>();
  let stream: AbortSignal | null | undefined;
  const ask = vi.fn(async (path: string, init: RequestInit) => {
    if (path.endsWith("/snapshot")) {
      return slow.promise;
    }
    if (path.includes("/stream")) {
      stream = init.signal;
      return new Response(new ReadableStream());
    }
    return new Response(null, { status: 401 });
  });
  vi.stubGlobal("fetch", ask);
  const ahead = kept.fetchAhead("second");
  await api.stream("first", new AbortController().signal);
  await expect(api.models()).rejects.toMatchObject({ name: "SignedOut" });
  slow.resolve(Response.json(snapshot));
  await ahead;
  expect(stream?.aborted).toBe(true);
  expect(kept.kept("second")).toBeUndefined();
  await expect(api.list()).rejects.toMatchObject({ name: "SignedOut" });
  expect(ask).toHaveBeenCalledTimes(4);
  expect(device.contents()).toEqual({});
});

it("stops old writes at the session boundary before the other tab's storage event arrives", async () => {
  const { kept, drafts, screen, unsent } = await open("ada");
  const chat = kept.kept("first");
  if (!chat) {
    throw new Error("No chat in boot");
  }
  kept.keep("first", chat);
  drafts.storeDraft("new", ["Ada's draft"]);
  device.setItem("kept/list-session", JSON.stringify({ id: "other", owner: "bob" }));
  device.setItem("unsent/draft/new", "Bob's draft");
  const before = device.contents();
  screen.dispatchEvent(new Event("pagehide"));
  drafts.returnToDraft("new", ["late"]);
  unsent.dropUnsent("draft/new");
  kept.keep("second", chat, undefined, "now");
  kept.storeModels({ default: { model: "old", thinking: "low" }, models: [] });
  kept.forgetAll();
  expect(device.contents()).toEqual(before);
  expect(kept.kept("second")).toBeUndefined();
});

it("leaves unsent words, replies and a pending send in this tab for their writer alone", async () => {
  vi.useFakeTimers();
  const { kept, drafts, unsent } = await open("ada");
  const pending = Promise.withResolvers<{ count: number }>();
  const save = vi
    .spyOn((await import("../web/api.ts")).api, "keepDraft")
    .mockImplementation(() => pending.promise);
  drafts.takeReturned("new", () => {});
  drafts.storeDraft("new", ["Ada's draft"]);
  drafts.saveDrafts();
  const settle = drafts.keepWhileSent("first", ["Held"], "m");
  unsent.putUnsent("message/m", { owner: "ada", written: ["Held"] });
  unsent.putUnsent("replies/first", { words: { one: "Her answer" } });
  kept.forgetAll();
  pending.resolve({ count: 1 });
  settle();
  unsent.dropUnsent("message/m");
  drafts.returnToDraft("new", ["A stale callback"]);
  drafts.saveDrafts();
  await vi.runAllTimersAsync();
  expect(save).toHaveBeenCalledTimes(1);
  expect(device.contents()).toEqual({});
  const other = await open("bob");
  expect(other.drafts.storedDraft("new")).toEqual([]);
  expect(other.unsent.unsentOf("").size).toBe(0);
  other.kept.forgetAll();
  const same = await open("ada");
  expect(same.drafts.storedDraft("new")).toEqual(["Ada's draft"]);
  expect(same.unsent.unsentOf("message/").get("m")).toMatchObject({ written: ["Held"] });
  expect(same.unsent.unsentOf("replies/").get("first")).toMatchObject({
    words: { one: "Her answer" },
  });
  expect(same.drafts.recoverDraft("first", new Set())).toMatchObject({
    message: ["Held"],
    retry: "m",
  });
});

it("retains an offered retry's key for its writer even after the draft text was saved", async () => {
  vi.useFakeTimers();
  const { drafts, api, kept } = await open("ada");
  const save = vi.spyOn(api, "keepDraft").mockResolvedValue({ count: 1 });
  drafts.offerRetry("first", ["Did it arrive?"], "attempt", true);
  await vi.runAllTimersAsync();
  expect(save).toHaveBeenCalledTimes(1);
  expect(tab.getItem("draft/first")).toContain('"isSaved":true');
  kept.forgetAll();
  const other = await open("bob");
  expect(other.drafts.retryDraft("first")).toBeUndefined();
  other.kept.forgetAll();
  const same = await open("ada");
  expect(same.drafts.retryDraft("first")).toEqual({ message: ["Did it arrive?"], key: "attempt" });
  expect(same.drafts.recoverDraft("first", new Set(["attempt"]))?.message).toEqual([]);
});

it("lets two tabs confirm the same sign-in when both opened before their first answer", async () => {
  const first = await open();
  const remember = device.getItem("kept/list-session");
  tab = storage();
  const second = await open();
  expect(device.getItem("kept/list-session")).toBe(remember);
  first.kept.noteSignedIn("ada");
  second.screen.dispatchEvent(Object.assign(new Event("storage"), { key: "kept/list-session" }));
  second.kept.noteSignedIn("ada");
  expect(first.kept.stillSignedInHere()).toBe(true);
  expect(second.kept.stillSignedInHere()).toBe(true);
  second.kept.forgetAll();
  expect(first.kept.stillSignedInHere()).toBe(false);
});

it("restores a bootless sign-in only after the worker identifies the writer", async () => {
  const previous = await open("ada");
  previous.drafts.storeDraft("new", ["Write again"]);
  previous.kept.forgetAll();
  const current = await open();
  expect(current.drafts.storedDraft("new")).toEqual([]);
  expect(current.drafts.awaitingWriter()).toBe(true);
  current.kept.noteSignedIn("ada");
  expect(current.drafts.storedDraft("new")).toEqual(["Write again"]);
});

it("still knows who wrote an undelivered draft after its cached chat has expired", async () => {
  const previous = await open("ada");
  previous.drafts.storeDraft("first", ["A draft, not a cached chat"]);
  device.setItem("kept/signed-in-at", "1");
  tab = storage();
  const other = await open("grace");
  other.drafts.adoptUnsentDrafts();
  expect(other.drafts.storedDraft("first")).toEqual([]);
  expect(other.unsent.unsentOf("").size).toBe(0);
  other.kept.forgetAll();
  const same = await open("ada");
  same.drafts.adoptUnsentDrafts();
  expect(same.drafts.storedDraft("first")).toEqual(["A draft, not a cached chat"]);
});

it("keeps a sleeping tab's draft separate from the next owner's when it is reopened as a third", async () => {
  const old = await open("ada");
  old.drafts.storeDraft("first", ["An older writer"]);
  const whileAway = tab;
  tab = storage();
  const middle = await open("bob");
  middle.drafts.storeDraft("new", ["Another writer"]);
  tab = whileAway;
  const next = await open("grace");
  next.kept.forgetAll();
  const same = await open("bob");
  same.drafts.adoptUnsentDrafts();
  expect(same.drafts.storedDraft("first")).toEqual([]);
  expect(same.drafts.storedDraft("new")).toEqual(["Another writer"]);
  same.kept.forgetAll();
  const original = await open("ada");
  expect(original.drafts.storedDraft("first")).toEqual(["An older writer"]);
});

it("protects a later sign-in even when this tab could not save its own marker", async () => {
  const save = device.setItem;
  device.setItem = (key, value) => {
    if (key === "kept/list-session") {
      throw new Error("full");
    }
    save(key, value);
  };
  const old = await open("ada");
  expect(old.kept.wasBootedFresh()).toBe(true);
  device.setItem = save;
  device.setItem("kept/list-session", JSON.stringify({ id: "other", owner: "grace" }));
  device.setItem("unsent/draft/new", "Grace's words");
  const before = device.contents();
  old.drafts.storeDraft("new", ["Late"]);
  old.kept.forgetAll();
  expect(device.contents()).toEqual(before);
});

it("parks a held message rather than dropping it when the identity check finds a different writer", async () => {
  const old = await open("ada");
  old.unsent.putUnsent("message/m", { owner: "ada", written: ["Waiting"] });
  vi.stubGlobal("fetch", async () =>
    Response.json({ owner: "grace", role: "member", displayName: "Grace" }),
  );
  await expect(old.api.whoami()).rejects.toMatchObject({ name: "SignedOut" });
  expect(device.contents()).toEqual({});
  const next = await open("grace");
  expect(next.unsent.unsentOf("").size).toBe(0);
  const returned = await open("ada");
  expect(returned.unsent.unsentOf("message/").get("m")).toMatchObject({ written: ["Waiting"] });
});

it("checks a cached login before it can send work, even before the first list answer", async () => {
  const previous = await open("ada");
  previous.drafts.storeDraft("new", ["Only Ada's"]);
  const next = await open();
  const confirm = Promise.withResolvers<Response>();
  const ask = vi.fn(async () => confirm.promise);
  vi.stubGlobal("fetch", ask);
  next.drafts.saveDrafts();
  const saving = next.drafts.holdDraft("new");
  expect(ask).toHaveBeenCalledExactlyOnceWith("/api/whoami", expect.anything());
  confirm.resolve(Response.json({ owner: "bob" }));
  await saving;
  expect(ask).toHaveBeenCalledTimes(1);
  expect(next.kept.stillSignedInHere()).toBe(false);
  expect((await open("bob")).drafts.storedDraft("new")).toEqual([]);
  expect((await open("ada")).drafts.storedDraft("new")).toEqual(["Only Ada's"]);
});

it("keeps editing locally but holds network and cache writes during a sign-in check", async () => {
  const { drafts, api, kept, unsent } = await open("ada");
  const identity = Promise.withResolvers<Response>();
  const requested = Promise.withResolvers<void>();
  const ask = vi.fn(async (url: string, init: RequestInit) => {
    if (url === "/api/whoami") {
      requested.resolve();
      return identity.promise;
    }
    if (init.method === "POST") {
      return Response.json({ count: 1 });
    }
    return new Response(null, { status: 401 });
  });
  vi.stubGlobal("fetch", ask);
  const reads = Promise.allSettled([api.models(), api.list()]);
  await requested.promise;
  const models = device.getItem("kept/models/1");
  drafts.storeDraft("new", ["Keep typing"]);
  drafts.storeDraft("new", ["Still typing"]);
  unsent.putUnsent("message/m", { written: ["Waiting"] });
  expect(unsent.hasUnsent("message/m")).toBe(true);
  expect(drafts.storedDraft("new")).toEqual(["Still typing"]);
  kept.storeModels({ default: { model: "next", thinking: "low" }, models: [] });
  drafts.saveDrafts();
  const saving = drafts.holdDraft("new");
  expect(device.getItem("kept/models/1")).toBe(models);
  expect(device.getItem("unsent/message/m")).toContain("Waiting");
  expect(tab.getItem("draft/new")).toContain("Still typing");
  expect(ask.mock.calls.map(([path]) => path)).toEqual([
    "/api/models",
    "/api/list?tasks=preview",
    "/api/whoami",
  ]);
  identity.resolve(Response.json({ owner: "ada" }));
  await saving;
  await reads;
  expect(kept.stillSignedInHere()).toBe(true);
  expect(ask).toHaveBeenCalledTimes(4);
  const sent = ask.mock.calls.at(-1)?.[1];
  expect(new Headers(sent?.headers).get("x-page-owner")).toBe("ada");
  expect(String(sent?.body)).toContain("Still typing");
  expect(tab.getItem("draft/new")).toContain("Still typing");
  expect(device.getItem("unsent/message/m")).toContain("Waiting");
});

it("keeps edits made during an unsuccessful identity check for their writer", async () => {
  const { api, drafts } = await open("ada");
  const identity = Promise.withResolvers<Response>();
  const requested = Promise.withResolvers<void>();
  const ask = vi.fn(async (url: string) => {
    if (url === "/api/whoami") {
      requested.resolve();
      return identity.promise;
    }
    return new Response(null, { status: 401 });
  });
  vi.stubGlobal("fetch", ask);
  const read = api.models();
  await requested.promise;
  drafts.storeDraft("new", ["While checking"]);
  identity.resolve(new Response(null, { status: 401 }));
  await expect(read).rejects.toMatchObject({ name: "SignedOut" });
  expect(ask).toHaveBeenCalledTimes(2);
  expect(device.contents()).toEqual({});
  expect((await open("grace")).drafts.storedDraft("new")).toEqual([]);
  expect((await open("ada")).drafts.storedDraft("new")).toEqual(["While checking"]);
});

it("keeps a previous build's unsigned draft and a first unsigned send apart from the next writer", async () => {
  const old = JSON.stringify({ message: ["Before the upgrade"], isSaved: false });
  tab.setItem("draft/new", old);
  tab.setItem("unsent/draft/new", old);
  const unknown = await open();
  expect(unknown.drafts.storedDraft("new")).toEqual([]);
  unknown.drafts.storeDraft("first", ["Unknown writer"]);
  unknown.unsent.putUnsent("message/m", { written: ["Private"] });
  unknown.kept.forgetAll();
  const fresh = await open("bob");
  fresh.drafts.adoptUnsentDrafts();
  expect(fresh.drafts.storedDraft("new")).toEqual([]);
  expect(fresh.drafts.storedDraft("first")).toEqual([]);
  expect(fresh.unsent.unsentOf("").size).toBe(0);
  expect(JSON.stringify(tab.contents())).toContain("Before the upgrade");
});

it("keeps the writer of a new draft separate from the one a rolled-back page named", async () => {
  const first = await open("ada");
  first.drafts.storeDraft("first", ["Ada"]);
  tab.setItem("draft-owner", "ada");
  const old = JSON.stringify({ message: ["Bob"], isSaved: false });
  device.setItem("kept/list-session", JSON.stringify({ id: "older", owner: "bob" }));
  device.setItem("unsent/draft/new", old);
  tab.setItem("draft/new", old);
  const back = await open("ada");
  back.drafts.adoptUnsentDrafts();
  expect(back.drafts.storedDraft("first")).toEqual(["Ada"]);
  expect(back.drafts.storedDraft("new")).toEqual([]);
  const other = await open("bob");
  expect(other.drafts.storedDraft("new")).toEqual(["Bob"]);
});

it("does not displace a valid tab for a missing cache date or partial bootstrap", async () => {
  const first = await open("ada");
  tab = storage();
  device.removeItem("kept/signed-in-at");
  await open("ada");
  expect(first.kept.stillSignedInHere()).toBe(true);
  await open("ada", false);
  expect(first.kept.stillSignedInHere()).toBe(true);
});

it("still opens and clears the device when the tab has no more space", async () => {
  const first = await open("ada");
  first.drafts.storeDraft("new", ["At capacity"]);
  tab = storage();
  tab.setItem = () => {
    throw new DOMException("full", "QuotaExceededError");
  };
  const shell = await open();
  shell.kept.forgetAll();
  expect(device.contents()).toEqual({});
});

it("keeps typing and Undo through an offline identity check, including on reload", async () => {
  vi.useFakeTimers();
  const { api, drafts, unsent } = await open("ada");
  unsent.putUnsent("message/m", { owner: "ada", written: ["Taken back"] });
  vi.stubGlobal("fetch", async (url: string) => {
    if (url === "/api/whoami") {
      throw new TypeError("Offline");
    }
    return new Response(null, { status: 401 });
  });
  await expect(api.models()).rejects.toThrow("Offline");
  unsent.dropUnsent("message/m");
  drafts.offerRetry("first", ["Taken back"], "m", false);
  drafts.storeDraft("new", ["Still here"]);
  await vi.advanceTimersByTimeAsync(1000);
  const back = await open("ada");
  expect(back.unsent.hasUnsent("message/m")).toBe(false);
  expect(back.drafts.retryDraft("first")).toEqual({ key: "m", message: ["Taken back"] });
  expect(back.drafts.storedDraft("new")).toEqual(["Still here"]);
});

it("retains the labelled tab copy if a full store refuses a longer name on sign-out", async () => {
  const first = await open("ada");
  first.drafts.storeDraft("new", ["Don't lose this"]);
  const write = tab.setItem;
  tab.setItem = (name, value) => {
    if (name.startsWith("waiting/")) {
      throw new DOMException("full", "QuotaExceededError");
    }
    write(name, value);
  };
  first.kept.forgetAll();
  expect(device.contents()).toEqual({});
  const other = await open("bob");
  other.drafts.adoptUnsentDrafts();
  expect(other.drafts.storedDraft("new")).toEqual([]);
  tab.setItem = write;
  const back = await open("ada");
  back.drafts.adoptUnsentDrafts();
  expect(back.drafts.storedDraft("new")).toEqual(["Don't lose this"]);
});
