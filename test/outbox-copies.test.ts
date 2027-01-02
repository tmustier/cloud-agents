import type { Posted } from "../web/outbox.ts";
import type { isFor, Stamp, Stored, StoredFile } from "../web/outbox-store.ts";
import type { TimelineFile } from "../src/timeline.ts";
import { beforeEach, expect, it, vi } from "vite-plus/test";
import { storage } from "./page-data.ts";

const device = storage();
const tab = storage();
/** IndexedDB, as far as `outbox-store.ts` shows it. */
const copies = {
  sends: new Map<string, Stamp>(),
  files: new Map<string, StoredFile>(),
  works: true,
};
const isSameStamp = (one: unknown, other: Stamp) =>
  one !== null &&
  typeof one === "object" &&
  "at" in one &&
  one.at === other.at &&
  "generation" in one &&
  one.generation === other.generation;

vi.mock("../web/outbox-store.ts", async (original) => ({
  isFor: (await original<{ isFor: typeof isFor }>()).isFor,
  isSameStamp,
  keepsFiles: () => copies.works,
  keepSend: async (key: string, value: Stamp, isUpdate: boolean): Promise<Stored> => {
    if (!copies.works) {
      return "failed";
    }
    if (isUpdate && !isSameStamp(copies.sends.get(key), value)) {
      return "gone";
    }
    copies.sends.set(key, structuredClone(value));
    return "kept";
  },
  sendAt: async (key: string) => (copies.works ? { value: copies.sends.get(key) } : undefined),
  dropSend: async (key: string, stamp: Stamp) => {
    if (isSameStamp(copies.sends.get(key), stamp)) {
      copies.sends.delete(key);
    }
  },
  sendsKept: async () => new Map(copies.sends),
  keepFile: async (id: string, stored: StoredFile) => void copies.files.set(id, stored),
  fileAt: async (id: string) => copies.files.get(id),
  dropFile: async (id: string) => void copies.files.delete(id),
  tidyStore: async () => {},
  forgetStore: async () => {
    copies.sends.clear();
    copies.files.clear();
  },
}));

const body = { text: "Hello", files: [], steer: true, id: "m1" };
const message: Posted = { kind: "message", key: "m1", agent: "a", written: ["Hello"], body };
const source = new File(["picture"], "photo.gif", { type: "image/gif" });
const chip = { kind: "file" as const, id: "picked", label: source.name, type: source.type };
const arrived: TimelineFile = {
  id: "remote",
  name: source.name,
  contentType: source.type,
  size: 7,
};
const lost = new TypeError("Load failed");
const messages = () =>
  Array.from({ length: device.length }, (_, index) => device.key(index) ?? "").filter((name) =>
    name.startsWith("unsent/message/"),
  );

async function openPage(person = "ada", isNamed = true) {
  vi.resetModules();
  vi.stubGlobal("window", new EventTarget());
  const owner = await import("../web/owner.ts");
  owner.readDeviceSession();
  if (owner.session === undefined) {
    owner.reserveSession(isNamed ? person : undefined);
  }
  const { api } = await import("../web/api.ts");
  vi.spyOn(api, "whoami").mockResolvedValue({ owner: person, role: "member", displayName: "Ada" });
  vi.spyOn(api, "keepDraft").mockResolvedValue({ count: 0 });
  const send = vi.spyOn(api, "send").mockResolvedValue({ operationId: "one" });
  const start = vi.spyOn(api, "start").mockResolvedValue({ id: "made" });
  const upload = vi.spyOn(api, "upload");
  const box = await import("../web/outbox.ts");
  const drafts = await import("../web/draft.ts");
  const uploads = await import("../web/uploads.ts");
  return { owner, api, send, start, upload, box, drafts, uploads };
}

/** What WebKit does with a value it can't save. */
const loseValues = () => {
  for (const name of messages()) {
    device.removeItem(name);
  }
};

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  vi.restoreAllMocks();
  vi.stubGlobal("localStorage", device);
  vi.stubGlobal("sessionStorage", tab);
  vi.stubGlobal("navigator", {});
  vi.stubGlobal(
    "document",
    Object.assign(new EventTarget(), { visibilityState: "visible", querySelector: () => null }),
  );
  tab.clear();
  device.clear();
  copies.sends.clear();
  copies.files.clear();
  copies.works = true;
});

it.each([true, false])(
  "sends what the device took back a moment after it was written (second copy: %s)",
  async (works) => {
    copies.works = works;
    const page = await openPage();
    page.box.hold(message);
    await vi.advanceTimersByTimeAsync(1);
    loseValues();
    const sent = page.box.sendHeld(
      "m1",
      () => page.api.send("a", body),
      () => {},
    );
    await vi.runAllTimersAsync();
    await expect(sent).resolves.toEqual({ operationId: "one" });
    expect(copies.sends.size).toBe(0);
  },
);

it("goes on trying through lost answers when only the second copy is left, and after the app was closed", async () => {
  const first = await openPage();
  first.send.mockRejectedValue(lost);
  first.box.hold(message);
  const waits = vi.fn<(why: string | undefined) => void>();
  void first.box.sendHeld("m1", () => first.api.send("a", body), waits).catch(() => {});
  await vi.advanceTimersByTimeAsync(1);
  loseValues();
  await vi.advanceTimersByTimeAsync(3000);
  expect(first.send.mock.calls.length).toBeGreaterThan(1);
  expect(waits).toHaveBeenLastCalledWith("Waiting for a connection");

  tab.clear();
  const again = await openPage();
  again.box.sendWhatWaits();
  await again.box.outboxRead();
  await vi.runAllTimersAsync();
  expect(again.send).toHaveBeenCalledExactlyOnceWith("a", body, expect.any(AbortSignal));
  expect(copies.sends.size).toBe(0);
  expect(messages()).toEqual([]);
});

it("sends what was queued with its picture before the device knew who is signed in", async () => {
  const written = ["Look", chip];
  const first = await openPage("ada", false);
  first.upload.mockRejectedValue(lost);
  first.uploads.startUpload(chip, source, { draft: "a", to: undefined }).catch(() => {});
  first.box.hold({ ...message, written });
  await vi.advanceTimersByTimeAsync(1);
  loseValues();
  expect([...copies.sends.values(), ...copies.files.values()]).not.toContainEqual(
    expect.objectContaining({ owner: expect.anything() }),
  );

  tab.clear();
  device.clear();
  const again = await openPage();
  again.upload.mockResolvedValue(arrived);
  again.box.sendWhatWaits();
  await vi.advanceTimersByTimeAsync(5000);
  expect(again.send.mock.calls.map(([, { files }]) => files)).toEqual([["remote"]]);
});

it("leaves what somebody else queued", async () => {
  const first = await openPage();
  first.box.hold(message);
  await vi.advanceTimersByTimeAsync(1);
  tab.clear();
  device.clear();
  const again = await openPage("bob");
  again.box.sendWhatWaits();
  await vi.runAllTimersAsync();
  expect(again.send).not.toHaveBeenCalled();
});

it("does not send what another tab sent or took back meanwhile", async () => {
  const page = await openPage();
  page.box.hold(message);
  await vi.advanceTimersByTimeAsync(1);
  loseValues();
  copies.sends.clear();
  const sent = page.box.sendHeld(
    "m1",
    () => page.api.send("a", body),
    () => {},
  );
  await vi.runAllTimersAsync();
  await expect(sent).resolves.toBeUndefined();
  expect(page.send).not.toHaveBeenCalled();
});

it("takes its second copy off the device with the sign-in", async () => {
  const page = await openPage();
  page.box.hold(message);
  await vi.advanceTimersByTimeAsync(1);
  expect(copies.sends.size).toBe(1);
  page.owner.forgetAll();
  await vi.advanceTimersByTimeAsync(1);
  expect(copies.sends.size).toBe(0);
});

it("waits with a picture for a connection, and says so", async () => {
  const page = await openPage();
  page.upload.mockRejectedValueOnce(lost).mockRejectedValueOnce(lost).mockResolvedValue(arrived);
  page.uploads.startUpload(chip, source, { draft: "a", to: undefined }).catch(() => {});
  const waits = vi.fn<(why: string | undefined) => void>();
  const ids = page.uploads.arrivedIds(["Look", chip], waits);
  await vi.advanceTimersByTimeAsync(1);
  expect(page.uploads.uploadPhaseOf(chip.id)).toMatchObject({ state: "going" });
  expect(waits.mock.calls).toEqual([["Waiting for a connection"]]);
  await vi.runAllTimersAsync();
  await expect(ids).resolves.toEqual(["remote"]);
  expect(page.upload).toHaveBeenCalledTimes(3);
  expect(copies.files.size).toBe(0);
});

it("still says that a picture is refused", async () => {
  const page = await openPage();
  page.upload.mockRejectedValue(new Error("That file is too large."));
  page.uploads.startUpload(chip, source, { draft: "a", to: undefined }).catch(() => {});
  await expect(page.uploads.arrivedIds([chip])).rejects.toThrow("too large");
  expect(page.upload).toHaveBeenCalledTimes(1);
});

it("uploads the picture of a queued message after the app was closed, then sends it before the next one", async () => {
  const written = ["Look", chip];
  const first = await openPage();
  first.upload.mockRejectedValue(lost);
  first.uploads.startUpload(chip, source, { draft: "a", to: undefined }).catch(() => {});
  first.box.hold({ ...message, written });
  first.box.hold({ ...message, key: "m2", body: { ...body, id: "m2" } });
  await vi.advanceTimersByTimeAsync(1);

  tab.clear();
  const again = await openPage();
  again.upload.mockRejectedValueOnce(lost).mockResolvedValue(arrived);
  again.box.sendWhatWaits();
  // The first page, which here is not really gone, goes on trying.
  await vi.advanceTimersByTimeAsync(5000);
  expect(again.send.mock.calls.map(([, { id, files }]) => [id, files])).toEqual([
    ["m1", ["remote"]],
    ["m2", []],
  ]);
  expect(copies.sends.size + copies.files.size).toBe(0);
  expect(again.drafts.storedDraft("a")).toEqual([]);
});

it("gives a queued task back when the device no longer has its picture", async () => {
  const written = ["Look", chip];
  const first = await openPage();
  first.box.hold({ ...message, written });
  await vi.advanceTimersByTimeAsync(1);
  tab.clear();
  const again = await openPage();
  const refused = vi.fn<(problem: { text: string }) => void>();
  again.box.hearRefusals(refused);
  again.box.sendWhatWaits();
  await vi.runAllTimersAsync();
  expect(refused.mock.calls[0]?.[0].text).toContain("photo.gif is no longer on this device");
  expect(again.drafts.storedDraft("a")).toEqual(written);
  expect(again.send).not.toHaveBeenCalled();
});

it("finds the picture of a draft again after the app was closed", async () => {
  const first = await openPage();
  first.upload.mockRejectedValue(lost);
  first.uploads.startUpload(chip, source, { draft: "a", to: undefined }).catch(() => {});
  await vi.advanceTimersByTimeAsync(1);
  const again = await openPage();
  again.upload.mockResolvedValue(arrived);
  expect(again.uploads.unknownFiles([chip])).toEqual([chip.id]);
  await again.uploads.resumeUploads([chip], "a");
  await expect(again.uploads.arrivedIds([chip])).resolves.toEqual(["remote"]);
});

const choice = { model: "test", thinking: "low", speed: "standard" as const };
const startOf = (key: string, task: string): Extract<Posted, { kind: "start" }> => ({
  kind: "start",
  key,
  written: [task],
  row: { task, model: "test" },
  body: { ...choice, task, files: [], requestId: key, sendsDraft: true },
});

/** Sends `task` from New thread, which the Worker turns away. */
async function refuseStart(page: Awaited<ReturnType<typeof openPage>>, key: string, task: string) {
  const { startAgent } = await import("../web/start-agent.ts");
  const { beginStart } = await import("../web/starting.ts");
  const { row, written, body: asked } = startOf(key, task);
  page.start.mockRejectedValueOnce(new Error("No room."));
  const shown = beginStart(row);
  const settle = page.drafts.keepWhileSent("new", written, key);
  await expect(
    startAgent(shown, async () => asked, { held: { key, now: () => ({ row, written }) } }),
  ).resolves.toBeUndefined();
  settle();
  return shown;
}
const waitingIn = async () => {
  const { visibleStarts } = await import("../web/starting.ts");
  return visibleStarts().map(({ row, waits }) => [row.task, row.status, waits?.why]);
};

it("keeps each refused new agent in the list, also after the app was closed, and New thread free", async () => {
  const first = await openPage();
  const reported = vi.fn<(problem: { text: string }) => void>();
  first.box.hearRefusals(reported);
  await refuseStart(first, "one", "Mend the roof");
  await refuseStart(first, "two", "Sweep the path");
  const both = [
    ["Sweep the path", "failed", "No room."],
    ["Mend the roof", "failed", "No room."],
  ];
  expect(await waitingIn()).toEqual(both);
  expect(reported.mock.calls[0]?.[0].text).toBe(
    "Your task wasn’t sent: No room. It’s saved in Threads.",
  );
  expect(first.drafts.storedDraft("new")).toEqual([]);

  tab.clear();
  loseValues();
  const again = await openPage();
  again.box.sendWhatWaits();
  await again.box.outboxRead();
  await vi.runAllTimersAsync();
  expect(await waitingIn()).toEqual(both);
  expect(again.start).not.toHaveBeenCalled();
  expect(again.drafts.recoverDraft("new", new Set())).toBeUndefined();
});

it("sends a refused new agent again as the same one, and forgets it once it started", async () => {
  const page = await openPage();
  await refuseStart(page, "one", "Mend the roof");
  page.start.mockRejectedValueOnce(new Error("Still no room."));
  await page.box.sendRefused("one");
  expect(await waitingIn()).toEqual([["Mend the roof", "failed", "Still no room."]]);
  await Promise.all([page.box.sendRefused("one"), page.box.sendRefused("one")]);
  expect(page.start.mock.calls.map(([{ requestId }]) => requestId)).toEqual(["one", "one", "one"]);
  await vi.runAllTimersAsync();
  expect(messages()).toEqual([]);
  expect(copies.sends.size).toBe(0);
});

it("takes a refused new agent back into New thread to edit it, or forgets it", async () => {
  const page = await openPage();
  await refuseStart(page, "one", "Mend the roof");
  await refuseStart(page, "two", "Sweep the path");
  page.box.takeBack("one");
  await expect(page.box.dropRefused("two")).resolves.toEqual(["Sweep the path"]);
  await vi.runAllTimersAsync();
  expect(page.drafts.storedDraft("new")).toEqual(["Mend the roof"]);
  expect(await waitingIn()).toEqual([]);
  expect(messages()).toEqual([]);
  expect(copies.sends.size).toBe(0);
});

it("does not send again what another tab sent meanwhile", async () => {
  const page = await openPage();
  await refuseStart(page, "one", "Mend the roof");
  await vi.runAllTimersAsync();
  loseValues();
  copies.sends.clear();
  await page.box.sendRefused("one");
  expect(page.start).toHaveBeenCalledOnce();
  expect(await waitingIn()).toEqual([]);
});

it("forgets a refused new agent that is in the list all the same", async () => {
  const page = await openPage();
  const shown = await refuseStart(page, "one", "Mend the roof");
  shown.confirm("made");
  await vi.runAllTimersAsync();
  expect(messages()).toEqual([]);
  expect(copies.sends.size).toBe(0);
});
