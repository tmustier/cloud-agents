import { beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { isDraftKey, parseDraft } from "../src/drafts.ts";
import type { TimelineFile } from "../src/timeline.ts";
import { webRefusal } from "../src/web.ts";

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

const kept = new Map<string, string>();
const lasting = new Map<string, string>();
vi.stubGlobal("sessionStorage", storageOf(kept));
vi.stubGlobal("localStorage", storageOf(lasting));

const saved: Array<{ key: string; text: string }> = [];
type Edit = { message: Array<string>; base: string; revision: string; replaces?: Array<string> };
const edits: Array<Edit> = [];
const tried: Array<Edit> = [];
const worker = {
  draft: { message: [] as Array<string>, revision: "", count: 0 },
  fails: false,
  /** Copies from elsewhere, beside the one that is saved. */
  left: 0,
};
vi.mock("../web/api.ts", () => ({
  api: {
    draft: async () => worker.draft,
    keepDraft: async (key: string, draft: Edit, _outlivesPage?: boolean, _signal?: AbortSignal) => {
      tried.push(draft);
      if (worker.fails) {
        throw new Error("offline");
      }
      edits.push(draft);
      saved.push({ key, text: draft.message.join("") });
      return { count: worker.left + (draft.message.length ? 1 : 0) };
    },
  },
}));

const { api } = await import("../web/api.ts");
const drafts = await import("../web/draft.ts");
const { markOf } = await import("../web/device.ts");

const inTab = (key: string): string => kept.get(`draft/${key}`) ?? "";
const onDevice = (key: string) =>
  [...lasting].flatMap(([name, value]) =>
    name.startsWith(`unsent/draft-edit/${key}/`) ? [value] : [],
  );

beforeEach(() => {
  vi.useFakeTimers();
  kept.clear();
  lasting.clear();
  saved.length = 0;
  edits.length = 0;
  tried.length = 0;
  worker.left = 0;
  worker.draft = { message: [], revision: "", count: 0 };
  worker.fails = false;
});

describe("a draft on the page", () => {
  it("is in the tab at once and on the Worker once writing rests", async () => {
    drafts.storeDraft("a", ["Hel"]);
    drafts.storeDraft("a", ["Hello"]);
    expect(drafts.storedDraft("a")).toEqual(["Hello"]);
    expect(saved).toEqual([]);
    await vi.runAllTimersAsync();
    expect(saved).toEqual([{ key: "a", text: "Hello" }]);
    expect(inTab("a")).toContain('"isSaved":true');
  });

  it("uses the open box's copy for successive edits, keeping both recovery copies current", async () => {
    const close = drafts.takeReturned("a", () => {});
    drafts.storeDraft("a", ["H"]);
    const get = vi.spyOn(sessionStorage, "getItem");
    try {
      drafts.storeDraft("a", ["He"]);
      drafts.storeDraft("a", ["Hello"]);
      expect(get).not.toHaveBeenCalled();
      expect(onDevice("a")).toEqual([inTab("a")]);
      expect(inTab("a")).toContain("Hello");
      close();
      expect(drafts.storedDraft("a")).toEqual(["Hello"]);
      expect(get).toHaveBeenCalledWith("draft/a");
      await vi.runAllTimersAsync();
      expect(saved).toEqual([{ key: "a", text: "Hello" }]);
    } finally {
      close();
      get.mockRestore();
    }
  });

  it("stays for another try when the Worker can't be reached, and only then outlives a sign-out", async () => {
    worker.fails = true;
    drafts.storeDraft("a", ["Unsaved"]);
    await vi.runAllTimersAsync();
    drafts.forgetSavedDrafts("ada");
    expect(drafts.storedDraft("a")).toEqual([]);
    drafts.resumeDrafts("ada");
    expect(drafts.storedDraft("a")).toEqual(["Unsaved"]);
    worker.fails = false;
    drafts.saveDrafts();
    await vi.runAllTimersAsync();
    expect(saved).toEqual([{ key: "a", text: "Unsaved" }]);
    drafts.forgetSavedDrafts();
    expect(inTab("a")).toBe("");
  });

  it("is left to the Worker while it is sent, which forgets it with the message", async () => {
    drafts.storeDraft("a", ["Yes"]);
    const settle = drafts.keepWhileSent("a", ["Yes"], "first");
    drafts.storeDraft("a", []);
    const release = await drafts.holdDraft("a");
    await vi.runAllTimersAsync();
    expect(saved).toEqual([]);
    expect(drafts.storedDraft("a")).toEqual([]);
    settle();
    release();
    await vi.runAllTimersAsync();
    expect(saved).toEqual([{ key: "a", text: "" }]);
    expect(inTab("a")).toBe("");
  });

  it("comes back before what was written meanwhile, in the box that is open by then", async () => {
    drafts.storeDraft("a", ["Yes"]);
    const settle = drafts.keepWhileSent("a", ["Yes"], "first");
    drafts.storeDraft("a", []);
    drafts.storeDraft("a", ["more"]);
    expect(inTab("a")).toContain('"key":"first"');
    expect(onDevice("a")).toEqual([expect.stringContaining("more")]);
    expect(onDevice("a")[0]).not.toContain('"pending"');
    const taken: Array<unknown> = [];
    const stop = drafts.takeReturned("a", (message) => taken.push(message));
    settle();
    drafts.returnToDraft("a", ["Yes"]);
    expect(taken).toEqual([["Yes"]]);
    expect(drafts.storedDraft("a")).toEqual(["Yes", "\n\n", "more"]);
    stop();
    drafts.returnToDraft("a", ["Again"]);
    expect(taken).toHaveLength(1);
  });

  it("is back in the box when the page was reloaded while it was sent", () => {
    kept.set(
      "draft/a",
      JSON.stringify({ message: ["more"], at: 5, isSaved: false, leaving: ["Yes"] }),
    );
    expect(drafts.storedDraft("a")).toEqual(["Yes", "\n\n", "more"]);
  });

  it("matches interrupted sends by key on reload, including repeated text", () => {
    const pending = [
      { message: ["Yes"], key: "first" },
      { message: ["Yes"], key: "second" },
    ];
    kept.set("draft/a", JSON.stringify({ message: [], pending, at: 1, isSaved: false }));
    expect(drafts.recoverDraft("a", new Set(["first"]))).toEqual({
      message: ["Yes"],
      retry: "second",
    });
    expect(drafts.storedDraft("a")).toEqual(["Yes"]);
  });

  it("retracts only the interrupted sends that later receipts account for, even after a save", async () => {
    const pending = [
      { message: ["Yes"], key: "one" },
      { message: ["Yes"], key: "two" },
    ];
    kept.set("draft/a", JSON.stringify({ message: ["Next"], pending, isSaved: false }));
    drafts.recoverDraft("a", new Set());
    expect(drafts.storedDraft("a")).toEqual(["Yes", "\n\n", "Yes", "\n\n", "Next"]);
    drafts.storeDraft("a", drafts.storedDraft("a"));
    await vi.runAllTimersAsync();
    expect(drafts.recoverDraft("a", new Set(["two"]))?.message).toEqual(["Yes", "\n\n", "Next"]);
    expect(drafts.recoverDraft("a", new Set(["one"]))?.message).toEqual(["Next"]);
    await vi.runAllTimersAsync();
    expect(saved.at(-1)).toEqual({ key: "a", text: "Next" });
  });

  it("leaves a retry that someone edited alone when the original receipt arrives", () => {
    const sent = { message: ["Yes"], key: "first" };
    kept.set("draft/a", JSON.stringify({ message: [], pending: [sent], isSaved: false }));
    drafts.recoverDraft("a", new Set());
    expect(drafts.retryDraft("a")).toEqual(sent);
    drafts.storeDraft("a", ["Yes, if possible"]);
    expect(drafts.retryDraft("a")).toBeUndefined();
    expect(drafts.recoverDraft("a", new Set(["first"]))).toBeUndefined();
    expect(drafts.storedDraft("a")).toEqual(["Yes, if possible"]);
  });

  it("reconciles sends from before a reload even when a new send beats the first receipts", () => {
    for (const accepted of [false, true]) {
      for (const stillSending of [false, true]) {
        const key = `chat-${accepted}-${stillSending}`;
        const pending = [{ message: ["Yes"], key: "first" }];
        kept.set(`draft/${key}`, JSON.stringify({ message: [], pending, isSaved: true }));
        drafts.storeDraft(key, ["Yes"]);
        const settle = drafts.keepWhileSent(key, ["Yes"], "second");
        drafts.storeDraft(key, []);
        if (!stillSending) {
          settle();
        }
        const recovered = drafts.recoverDraft(key, new Set(accepted ? ["first"] : []));
        if (stillSending) {
          expect(inTab(key)).toContain('"key":"second"');
          settle();
        }
        expect(recovered).toEqual({
          message: accepted ? [] : ["Yes"],
          retry: accepted ? undefined : "first",
        });
        expect(drafts.storedDraft(key)).toEqual(accepted ? [] : ["Yes"]);
        expect(drafts.recoverDraft(key, new Set())).toBeUndefined();
      }
    }
  });

  it("takes a remote revision only while the local copy is clean, even across skewed clocks", async () => {
    drafts.storeDraft("a", ["old"]);
    worker.draft = { message: ["from the desk"], revision: crypto.randomUUID(), count: 1 };
    expect(await drafts.newerDraft("a")).toBeUndefined();
    expect(drafts.storedDraft("a")).toEqual(["old"]);
    await vi.runAllTimersAsync();
    vi.setSystemTime(0);
    expect(await drafts.newerDraft("a")).toEqual(["from the desk"]);
    worker.draft = { message: ["late read"], revision: crypto.randomUUID(), count: 1 };
    const late = drafts.newerDraft("a");
    drafts.storeDraft("a", ["typing meanwhile"]);
    expect(await late).toBeUndefined();
    expect(drafts.storedDraft("a")).toEqual(["typing meanwhile"]);
  });

  it("opens the chosen draft even if focus or a receipt refreshes the box during the read", async () => {
    worker.draft = { message: ["From desk"], revision: crypto.randomUUID(), count: 1 };
    vi.spyOn(api, "draft").mockImplementationOnce(async () => {
      await drafts.newerDraft("a", () => false);
      return worker.draft;
    });
    expect(await drafts.newerDraft("a", () => true, true)).toEqual(["From desk"]);
    expect(drafts.storedDraft("a")).toEqual(["From desk"]);
  });

  it("can refresh again after a failed switch", async () => {
    vi.spyOn(api, "draft").mockRejectedValueOnce(new Error("offline"));
    await expect(drafts.newerDraft("a", () => true, true)).rejects.toThrow("offline");
    worker.draft = { message: ["From desk"], revision: crypto.randomUUID(), count: 1 };
    expect(await drafts.newerDraft("a")).toEqual(["From desk"]);
  });

  it("advances the edit base when a save finishes after more typing", async () => {
    drafts.storeDraft("a", ["one"]);
    drafts.saveDrafts();
    drafts.storeDraft("a", ["two"]);
    await vi.runAllTimersAsync();
    expect(saved).toEqual([
      { key: "a", text: "one" },
      { key: "a", text: "two" },
    ]);
    expect(drafts.storedDraft("a")).toEqual(["two"]);
    expect(edits[0]?.base).toBe("");
    expect(edits[1]?.base).toBe(edits[0]?.revision);
    expect(drafts.draftRevision("a")).toBe(edits[1]?.revision);
  });

  it("keeps typing here if switching cannot save it", async () => {
    drafts.storeDraft("a", ["only here"]);
    worker.fails = true;
    await expect(drafts.newerDraft("a", () => true, true)).rejects.toThrow(
      "Couldn’t save this draft",
    );
    expect(drafts.storedDraft("a")).toEqual(["only here"]);
  });

  it("is taken off the device where an earlier release left it", () => {
    lasting.set("draft/b", JSON.stringify(["kept for good"]));
    drafts.adoptOldDrafts();
    expect([...lasting.values()]).toEqual([inTab("b")]);
    expect(onDevice("b")).toEqual([inTab("b")]);
    expect(inTab("b")).toContain('"message":["kept for good"]');
    expect(inTab("b")).toContain('"isSaved":false');
  });
});

describe("a draft whose save got no answer", () => {
  it("has the next save take its place, also after the message went", async () => {
    worker.fails = true;
    drafts.storeDraft("a", ["figure out how"]);
    await vi.runAllTimersAsync();
    drafts.storeDraft("a", ["understand why"]);
    await vi.runAllTimersAsync();
    worker.fails = false;
    const settle = drafts.keepWhileSent("a", ["understand why"], "key");
    drafts.storeDraft("a", []);
    const release = await drafts.holdDraft("a");
    settle();
    release();
    await vi.runAllTimersAsync();
    const [first, second, last] = tried;
    expect(tried).toHaveLength(3);
    expect(second?.replaces).toEqual([first?.revision]);
    expect(last).toMatchObject({ message: [], replaces: [first?.revision, second?.revision] });
    drafts.storeDraft("a", ["next"]);
    await vi.runAllTimersAsync();
    expect(edits.at(-1)?.replaces).toEqual([]);
  });

  it("doesn’t keep a message waiting for a save that hangs", async () => {
    let given: AbortSignal | undefined;
    vi.spyOn(api, "keepDraft").mockImplementationOnce(
      (_key, _draft, _outlives, signal) =>
        new Promise((_, reject) => {
          given = signal;
          signal?.addEventListener("abort", () => reject(signal.reason));
        }),
    );
    drafts.storeDraft("a", ["Go"]);
    drafts.saveDrafts();
    expect(given?.aborted).toBe(false);
    const release = await drafts.holdDraft("a");
    expect(given?.aborted).toBe(true);
    release();
    await vi.runAllTimersAsync();
    expect(saved.at(-1)?.text).toBe("Go");
  });
});

it("leaves another saved copy out of the box after a message went, until it is opened", async () => {
  drafts.storeDraft("a", ["Sent"]);
  await vi.runAllTimersAsync();
  worker.left = 1;
  drafts.storeDraft("a", []);
  await vi.runAllTimersAsync();
  worker.draft = { message: ["An older copy"], revision: crypto.randomUUID(), count: 1 };
  expect(await drafts.newerDraft("a")).toBeUndefined();
  expect(drafts.copiesOf("a")).toBe(1);
  expect(drafts.storedDraft("a")).toEqual([]);
  worker.draft.count = 2;
  expect(await drafts.newerDraft("a")).toEqual(["An older copy"]);
});

const asks = (method: string, path: string) =>
  webRefusal(
    new Request(`https://agents.example/api${path}`, {
      method,
      headers: { origin: "https://agents.example" },
    }),
    new URL(`https://agents.example${path}`),
  );

describe("a draft on the Worker", () => {
  it("is text and chips under an agent's id or `new`, and not endless", () => {
    expect(parseDraft({ message: ["Hi ", { kind: "path", path: "a.ts" }], at: 5 })).toEqual({
      message: ["Hi ", { kind: "path", path: "a.ts" }],
      at: 5,
    });
    expect(parseDraft({ message: [], at: 5 })).toEqual({ message: [], at: 5 });
    expect(parseDraft({ message: [1], at: 5 })).toBeUndefined();
    expect(parseDraft({ message: "Hi", at: 5 })).toBeUndefined();
    expect(parseDraft({ message: ["Hi"] })).toBeUndefined();
    expect(parseDraft({ message: ["x".repeat(300_000)], at: 5 })).toBeUndefined();
    expect(isDraftKey("new")).toBe(true);
    expect(isDraftKey("0c2b06ff-abb2-4d49-97bb-0558bf63612e")).toBe(true);
    expect(isDraftKey("a/b")).toBe(false);
  });

  it("is the page's to read and keep", () => {
    expect(asks("GET", "/drafts/new")).toBeUndefined();
    expect(asks("POST", "/drafts/0c2b06ff-abb2")).toBeUndefined();
    expect(asks("POST", "/drafts/a/b")).toBe("not available here");
  });
});

describe("what stays on a device", () => {
  it("is named by a mark that doesn't say what it is for", () => {
    expect(markOf("tmustier/cloud-agents")).toMatch(/^[\da-f]{8}$/);
    expect(markOf("tmustier/cloud-agents")).toBe(markOf("tmustier/cloud-agents"));
    expect(markOf("tmustier/cloud-agents")).not.toBe(markOf("tmustier/cloud-agent"));
  });
});

it("gives voice-only drafts a task and preserves an accompanying instruction", () => {
  const file = { id: "clip", name: "voice.wav", contentType: "audio/wav", size: 100 };
  const chip = { kind: "file" as const, id: "recording", label: file.name, file, voice: true };
  drafts.storeDraft("spoken", [chip, "context"]);
  const restored = drafts.storedDraft("spoken");
  expect(drafts.needsAudioModel(restored, "anthropic/claude-opus-5-5")).toBe(true);
  expect(drafts.needsAudioModel(restored, undefined)).toBe(true);
  expect(drafts.needsAudioModel(restored, "openai-codex/gpt-6.3-astra")).toBe(false);
  expect(drafts.needsAudioModel([{ ...chip, voice: false }], "other")).toBe(false);
  expect(drafts.toSend([chip, " "])).toEqual({
    text: "Listen to the attached voice message.",
    files: [file.id],
  });
  expect(drafts.toSend(["Summarise this", chip])).toEqual({
    text: "Summarise this",
    files: [file.id],
  });
  expect(drafts.toSend([{ ...chip, voice: false }])).toEqual({
    text: "[voice.wav]",
    files: [file.id],
  });
});

const picture = (id: string, file?: TimelineFile) => ({
  kind: "file" as const,
  id,
  label: "image.png",
  type: "image/png",
  ...(file !== undefined && { file }),
});

describe("files in a draft", () => {
  const arrived = { id: "kept", name: "image.jpg", contentType: "image/jpeg", size: 9 };

  it("marks where each stands in the text, apart from the words beside it", () => {
    const report = { kind: "file" as const, id: "c", label: "report.pdf", type: "application/pdf" };
    expect(
      drafts.toSend(["Make", picture("a"), "look like ", picture("b"), report, ", please"]).text,
    ).toBe("Make [Image 1] look like [Image 2] [report.pdf], please");
    expect(drafts.toSend([picture("a")]).text).toBe("[Image 1]");
  });

  it("sends an option with the words that follow it as one answer to its question", () => {
    const chip = {
      kind: "reply" as const,
      id: "reply:1",
      label: "Tabs",
      question: "Which?",
      option: "Tabs",
    };
    expect(drafts.toSend([chip]).text).toBe("Which?\n→ Tabs");
    expect(drafts.toSend([chip, "smaller, please"]).text).toBe(
      "Which?\n→ Tabs, but smaller, please",
    );
    expect(drafts.toSend([chip, " but smaller"]).text).toBe("Which?\n→ Tabs, but smaller");
    expect(drafts.toSend([chip, " Tabs, but smaller"]).text).toBe("Which?\n→ Tabs, but smaller");
    expect(drafts.toSend([chip, picture("a"), "smaller"]).text).toBe(
      "Which?\n→ Tabs\n\n[Image 1] smaller",
    );
  });

  it("has a file that arrives after its chat was left, or after its message was sent", async () => {
    drafts.storeDraft("left", ["See ", picture("a")]);
    const settle = drafts.keepWhileSent("left", ["Sent ", picture("b")], "key");
    drafts.placeFile("left", "a", arrived);
    drafts.placeFile("left", "b", arrived);
    expect(drafts.toSend(drafts.storedDraft("left")).files).toEqual(["kept"]);
    const kept: unknown = JSON.parse(sessionStorage.getItem("draft/left") ?? "null");
    expect(kept).toMatchObject({ pending: [{ message: ["Sent ", { file: { id: "kept" } }] }] });
    settle();
  });
});
