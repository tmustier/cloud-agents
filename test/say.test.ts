import { beforeEach, describe, expect, it, vi } from "vitest";
import { normalizeKeptSaying, normalizeSentPart, say, sendElsewhere } from "../src/say.ts";
import type { KeptSaying, Said, Threads } from "../src/say.ts";
import type { AgentRecord } from "../src/protocol.ts";

const agent = (id: string, of: Partial<AgentRecord> = {}): AgentRecord => ({
  id,
  owner: "me",
  requester: "me",
  name: `Thread ${id}`,
  task: "x",
  model: "a/b",
  createdAt: 0,
  status: "idle",
  sandbox: false,
  pendingApprovals: 0,
  usageInput: 0,
  usageOutput: 0,
  usageCost: 0,
  updatedAt: 0,
  ...of,
});
const SAID: Said = {
  key: "k",
  text: "tick louder. fix the gutter",
  files: [],
  model: "a/b",
  modes: {},
};
const TWO = JSON.stringify({
  parts: [
    { begins: ["tick louder"], to: "1" },
    { begins: ["fix the gutter"], to: "new", name: "Gutter", project: "House" },
  ],
});

let kept: KeptSaying | undefined;
const ask = vi.fn<Threads["ask"]>();
const start = vi.fn<Threads["start"]>();
const send = vi.fn<Threads["send"]>();
const putAway = vi.fn<Threads["putAway"]>();
const threads: Threads = {
  mine: async () => [
    agent("a"),
    agent("helper", { parentId: "a" }),
    agent("theirs", { access: "view" }),
    agent("b", { needsYou: "question" }),
  ],
  projects: async () => [{ id: "p1", name: "House" }],
  ask,
  lastAnswer: async (id) => `${id} found three cars`,
  start,
  send,
  putAway,
  kept: async () => kept,
  keep: async (saying) => (kept ??= saying),
  change: async (saying) => {
    kept = saying;
  },
};

beforeEach(() => {
  kept = undefined;
  vi.resetAllMocks();
  start.mockImplementation(async ({ requestId, name = "Whole" }) => ({
    id: `new ${requestId}`,
    name,
  }));
});

describe("saying something without choosing a thread", () => {
  it("sends each thing to its thread or a new one, and once however often it is tried", async () => {
    ask.mockResolvedValue(TWO);
    const sent = await say(SAID, threads);
    expect(sent).toMatchObject([
      { words: "tick louder.", state: "existing", agent: { id: "a", name: "Thread a" } },
      { words: "fix the gutter", state: "created", agent: { id: "new k:1", name: "Gutter" } },
    ]);
    expect(send).toHaveBeenCalledWith("a", { id: "k:0", text: "tick louder.", files: [] });
    expect(start).toHaveBeenCalledWith(
      expect.objectContaining({ requestId: "k:1", task: "fix the gutter", project: "p1" }),
    );
    expect(await say(SAID, threads)).toEqual(sent);
    expect(ask).toHaveBeenCalledOnce();
    expect(send).toHaveBeenCalledOnce();
  });

  it("offers only threads of their own that no agent started", async () => {
    ask.mockResolvedValue(undefined);
    await say(SAID, threads);
    const text = JSON.stringify(ask.mock.calls[0]?.[0].messages);
    expect(text).toContain("Thread a");
    expect(text).toContain("2. Thread b");
    expect(text).not.toMatch(/helper|theirs/);
  });

  it("starts one thread with all of it when no model can sort", async () => {
    ask.mockResolvedValue(undefined);
    expect(await say(SAID, threads)).toMatchObject([{ words: SAID.text, state: "created" }]);
  });

  it("answers what they ask about their threads, from what those last said", async () => {
    ask
      .mockResolvedValueOnce('{"parts":[{"begins":[],"to":"ask","about":["2"]}]}')
      .mockResolvedValueOnce('{"answer":"Yes, three.","threads":["2"]}');
    expect(await say({ ...SAID, text: "any car yet?" }, threads)).toEqual([
      {
        words: "any car yet?",
        files: 0,
        state: "answered",
        answer: { text: "Yes, three.", about: ["b"] },
      },
    ]);
    const asked = JSON.stringify(ask.mock.calls[1]?.[0].messages);
    expect(asked).toContain("b found three cars");
    expect(asked).not.toContain("a found three cars");
    expect(asked).toContain("waits for their answer");
    expect(start).not.toHaveBeenCalled();
  });

  it("sends one elsewhere: puts away the thread it started, and tells the one it reached by mistake", async () => {
    ask.mockResolvedValue(TWO);
    await say(SAID, threads);
    const moved = await sendElsewhere("k", 1, { kind: "thread", id: "b" }, "new k:1", threads);
    expect(moved?.[1]).toMatchObject({ state: "existing", agent: { id: "b" } });
    expect(putAway).toHaveBeenCalledWith("new k:1");
    expect(send).toHaveBeenLastCalledWith("b", { id: "k:1:1", text: "fix the gutter", files: [] });

    // The answer was lost, and the phone asks again.
    expect(await sendElsewhere("k", 1, { kind: "thread", id: "b" }, "new k:1", threads)).toEqual(
      moved,
    );
    expect(putAway).toHaveBeenCalledOnce();

    const back = await sendElsewhere("k", 0, { kind: "none" }, "a", threads);
    expect(back?.[0]).toEqual({ words: "tick louder.", files: 0, state: "retracted" });
    expect(send).toHaveBeenLastCalledWith("a", {
      id: "k:0:1:back",
      text: "This was meant for another thread, so leave it out: “tick louder.”",
      files: [],
    });
    expect(await sendElsewhere("k", 7, { kind: "none" }, undefined, threads)).toBeUndefined();
  });

  it("lazily migrates legacy stored SentPart rows with isNew/isTakenBack flags", async () => {
    expect(
      normalizeSentPart({
        words: "hello",
        files: 1,
        agent: { id: "a", name: "A" },
        isNew: true,
        isTakenBack: false,
      }),
    ).toEqual({ words: "hello", files: 1, state: "created", agent: { id: "a", name: "A" } });
    expect(
      normalizeSentPart({
        words: "hello",
        files: 0,
        agent: { id: "a", name: "A" },
        isNew: false,
        isTakenBack: false,
      }),
    ).toEqual({ words: "hello", files: 0, state: "existing", agent: { id: "a", name: "A" } });
    // Illegal legacy flag mix (isNew + isTakenBack) normalizes cleanly to retracted.
    expect(
      normalizeSentPart({
        words: "oops",
        files: 0,
        agent: { id: "a", name: "A" },
        isNew: true,
        isTakenBack: true,
      }),
    ).toEqual({ words: "oops", files: 0, state: "retracted" });
    expect(
      normalizeSentPart({
        words: "status?",
        files: 0,
        isNew: false,
        isTakenBack: false,
        answer: { text: "All good.", about: ["a"] },
      }),
    ).toEqual({
      words: "status?",
      files: 0,
      state: "answered",
      answer: { text: "All good.", about: ["a"] },
    });

    const legacy = normalizeKeptSaying({
      said: SAID,
      parts: [{ words: "fix the gutter", files: [], to: { kind: "new", name: "Gutter" } }],
      sent: [
        {
          words: "fix the gutter",
          files: 0,
          agent: { id: "new k:0", name: "Gutter" },
          isNew: true,
          isTakenBack: false,
          moves: 0,
        },
      ],
    });
    kept = legacy;
    const moved = await sendElsewhere("k", 0, { kind: "thread", id: "b" }, "new k:0", threads);
    expect(moved).toEqual([
      {
        words: "fix the gutter",
        files: 0,
        state: "existing",
        agent: { id: "b", name: "Thread b" },
      },
    ]);
    expect(putAway).toHaveBeenCalledWith("new k:0");
  });
});
