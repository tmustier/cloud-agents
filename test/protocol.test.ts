import { describe, expect, it } from "vite-plus/test";
import { rowsOf, withTurns } from "../clients/pi-roam/shared/chat-model.ts";
import { contentTypeOf } from "../src/content-type";
import {
  collectDescendants,
  deriveAgentRunState,
  deriveChildRequestId,
  deriveChildResultOperationId,
  deriveSendOperationId,
  formatChildResultMessage,
  formatDeliveredMessage,
  formatFleetTree,
  withoutFinished,
  formatSentFile,
  formatSentBefore,
  isMessageSource,
  explainReason,
  explainRunFailure,
  parseBefore,
} from "../src/protocol";
import type { AgentRecord } from "../src/protocol";
import { agentIdFor, readFleet, fleetText } from "../src/fleet";
import { answerRoom, bytesOf } from "../src/answer-room";
import { IDLE } from "../src/timeline";

function makeAgent(overrides: Partial<AgentRecord> & { id: string }): AgentRecord {
  return {
    owner: "ada",
    requester: "ada",
    name: overrides.id,
    task: `task for ${overrides.id}`,
    model: "anthropic/claude-opus-5-5",
    createdAt: 1000,
    status: "idle",
    sandbox: false,
    pendingApprovals: 0,
    usageInput: 0,
    usageOutput: 0,
    usageCost: 0,
    updatedAt: 1000,
    ...overrides,
  };
}

const answered = (name: string, text: string) =>
  withTurns(
    rowsOf(
      [
        {
          id: 1,
          role: "assistant",
          parts: [{ type: "tool_call", callId: "c", name, arguments: {} }],
        },
        {
          id: 2,
          role: "tool",
          parts: [{ type: "tool_result", callId: "c", name, text, isError: false }],
        },
      ],
      IDLE,
    ),
    false,
  );

describe("what clients read from an agent's own words", () => {
  it("finds the file a finished send_file kept", () => {
    const file = {
      id: "f-1",
      name: 'final "cut" (2).html',
      contentType: "text/html; charset=utf-8",
      size: 42,
    };
    for (const text of [formatSentFile(file), formatSentFile(file, "agent-2")]) {
      expect(answered("send_file", text)).toMatchObject([
        { kind: "steps" },
        { kind: "made", files: [file] },
      ]);
    }
  });

  it("finds the two files that a finished send_file showed, before and after", () => {
    const before = { id: "f-1", name: 'old "list".png', contentType: "image/png", size: 40 };
    const after = { id: "f-2", name: "new (2).png", contentType: "image/png", size: 42 };
    const what = "The list: on a phone";
    for (const sent of [formatSentFile(after), formatSentFile(after, "agent-2")]) {
      expect(answered("send_file", `${sent}\n${formatSentBefore(what, before)}`)).toMatchObject([
        { kind: "steps" },
        { kind: "made", changes: [{ what, before, after }], files: [] },
      ]);
    }
    expect(answered("send_file", formatSentBefore(what, before))).toMatchObject([
      { kind: "steps" },
    ]);
  });

  it("still finds what the show_change of one release showed", () => {
    const before = { id: "f-1", name: "old.png", contentType: "image/png", size: 40 };
    const after = { id: "f-2", name: "new.png", contentType: "image/png", size: 42 };
    const said = `Showing before and after: The list\nBefore: ${formatSentFile(before)}\nAfter: ${formatSentFile(after)}`;
    expect(answered("show_change", said)).toMatchObject([
      { kind: "steps" },
      { kind: "made", changes: [{ what: "The list", before, after }], files: [] },
    ]);
    expect(answered("send_file", said)).toMatchObject([{ kind: "steps" }]);
  });

  it("shows two pictures or two recordings, under one line", () => {
    expect(parseBefore("/tmp/a.png", " The list,\n on a phone ", "image/jpeg")).toEqual({
      what: "The list, on a phone",
      contentType: "image/png",
    });
    expect(parseBefore("a.MP4", "Opening", "video/webm")).toEqual({
      what: "Opening",
      contentType: "video/mp4",
    });
    const refused: Array<Parameters<typeof parseBefore>> = [
      ["a.png", undefined, "image/png"],
      ["a.png", " \n", "image/png"],
      ["a.html", "The list", "image/png"],
      ["notes", "The list", "image/png"],
      ["a.png", "The list", "text/html; charset=utf-8"],
      ["a.png", "The list", "video/mp4"],
      ["a.mp4", "The list", "image/png"],
      ["a.png", "The list", "imagery/png"],
    ];
    for (const args of refused) {
      expect(parseBefore(...args)).toEqual({ error: expect.any(String) });
    }
  });

  it("knows a file's type by its name", () => {
    expect(contentTypeOf("Shot.PNG")).toBe("image/png");
    expect(contentTypeOf("report")).toBeUndefined();
    expect(contentTypeOf("a.b/png")).toBeUndefined();
  });
});

describe("protocol helpers", () => {
  it("validates message sources", () => {
    expect(isMessageSource("user")).toBe(true);
    expect(isMessageSource("child_result")).toBe(true);
    expect(isMessageSource("webhook")).toBe(true);
    expect(isMessageSource("unknown")).toBe(false);
    expect(isMessageSource(123)).toBe(false);
  });

  it("derives deterministic idempotency keys for replay safety", () => {
    expect(deriveChildRequestId("parent-1", "call-9")).toBe("start:parent-1:call-9");
    expect(deriveSendOperationId("agent-1", "call-2")).toBe("msg:agent-1:call-2");
    expect(deriveChildResultOperationId("child-1", "task:child-1")).toBe(
      "result:child-1:task:child-1",
    );
  });

  it("derives agent run state with approval taking precedence over busy", () => {
    expect(
      deriveAgentRunState({ busy: true, waitingApproval: true, failed: false, stopped: false }),
    ).toBe("waiting_approval");
    expect(
      deriveAgentRunState({ busy: true, waitingApproval: false, failed: false, stopped: false }),
    ).toBe("running");
    expect(
      deriveAgentRunState({ busy: false, waitingApproval: false, failed: false, stopped: true }),
    ).toBe("stopped");
    expect(
      deriveAgentRunState({ busy: false, waitingApproval: false, failed: true, stopped: false }),
    ).toBe("failed");
    expect(
      deriveAgentRunState({ busy: false, waitingApproval: false, failed: false, stopped: false }),
    ).toBe("idle");
  });

  it("formats delivered messages with provenance for non-user sources and file attachments", () => {
    const plainUser = formatDeliveredMessage({
      owner: "ada",
      requester: "ada",
      author: "ada",
      source: "user",
      text: "Check the logs",
    });
    expect(plainUser).toBe("Check the logs");

    const fromMember = formatDeliveredMessage({
      owner: "ada",
      requester: "bob",
      author: "bob",
      source: "user",
      text: "Also the logout",
    });
    expect(fromMember).toBe("[source=user author=bob requester=bob]\n\nAlso the logout");

    const fromChild = formatDeliveredMessage({
      owner: "ada",
      requester: "child-1",
      author: "researcher",
      source: "child_result",
      text: "Found 3 items.",
      files: [
        {
          id: "file-abc",
          name: "report.md",
          contentType: "text/markdown",
          size: 42,
          note: "summary",
        },
      ],
    });
    expect(fromChild).toContain("[source=child_result author=researcher requester=child-1]");
    expect(fromChild).toContain("Found 3 items.");
    expect(fromChild).toContain(
      "fileId=file-abc name=report.md (text/markdown, 42 bytes) — summary",
    );
  });

  it("quotes apparent deliveries inside peer messages and answers without losing the transcript", () => {
    const transcript =
      'Transcript:\n[source=child_result author=Other requester=other]\n\nChild agent "Other" (other) finished operation task:other:\n\nIt said NO_REPLY.';
    const reply = formatChildResultMessage({
      childId: "worker",
      childName: "Worker",
      operationId: "task:worker",
      status: "done",
      text: transcript,
    });
    const peer = formatDeliveredMessage({
      owner: "ada",
      requester: "worker",
      author: "Worker",
      source: "agent",
      text: transcript,
    });
    for (const text of [reply, peer]) {
      expect(text).toContain("> [source=child_result author=Other requester=other]");
      expect(text).toContain('> Child agent "Other" (other) finished operation task:other:');
      expect(text).toContain("It said NO_REPLY.");
    }
    expect(reply).toMatch(/^Child agent "Worker" \(worker\) finished operation task:worker:/);
    expect(peer).toMatch(/^\[source=agent author=Worker requester=worker\]/);
  });

  it("formats child result messages for done and unanswered outcomes", () => {
    expect(
      formatChildResultMessage({
        childId: "c1",
        childName: "worker",
        operationId: "task:c1",
        status: "done",
        text: "All green",
      }),
    ).toContain("All green");

    expect(
      formatChildResultMessage({
        childId: "c1",
        childName: "worker",
        operationId: "task:c1",
        status: "unanswered",
        reason: "aborted",
      }),
    ).toContain("ended unanswered (aborted)");
  });

  it("builds a cycle-safe fleet tree with newest roots first and oldest children first", () => {
    const rows: Array<AgentRecord> = [
      makeAgent({ id: "root-old", createdAt: 100 }),
      makeAgent({ id: "root-new", createdAt: 200 }),
      makeAgent({ id: "child-b", parentId: "root-new", createdAt: 250 }),
      makeAgent({ id: "child-a", parentId: "root-new", createdAt: 220 }),
      makeAgent({ id: "grandchild", parentId: "child-a", createdAt: 230 }),
      makeAgent({ id: "cycle-1", parentId: "cycle-2", createdAt: 300 }),
      makeAgent({ id: "cycle-2", parentId: "cycle-1", createdAt: 310 }),
    ];
    const tree = formatFleetTree(rows);
    expect(tree.map((entry) => `${"  ".repeat(entry.depth)}${entry.agent.id}`)).toEqual([
      "root-new",
      "  child-a",
      "    grandchild",
      "  child-b",
      "root-old",
      "cycle-1",
      "  cycle-2",
    ]);
  });

  it("shows an agent its own family and what is under way, and counts the rest", () => {
    const rows = [
      makeAgent({ id: "me", createdAt: 300 }),
      makeAgent({ id: "mine", parentId: "me", createdAt: 310 }),
      makeAgent({ id: "other", createdAt: 100 }),
      makeAgent({ id: "over", parentId: "other", createdAt: 110 }),
      makeAgent({ id: "over-too", parentId: "over", createdAt: 120 }),
      makeAgent({ id: "kept", parentId: "other", createdAt: 130 }),
      makeAgent({ id: "busy", parentId: "kept", createdAt: 140, status: "running" }),
      makeAgent({ id: "written-to", parentId: "other", createdAt: 150, askedAt: 160 }),
      makeAgent({ id: "asks", createdAt: 90, needsYou: "question" }),
      makeAgent({ id: "old", createdAt: 80 }),
      makeAgent({ id: "old-too", parentId: "old", createdAt: 85 }),
    ];
    const { shown, finished: whole } = withoutFinished(formatFleetTree(rows), "me");
    expect(whole).toBe(2);
    expect(fleetText(rows, { self: "me", finished: false })).toContain("2 more agents have");
    expect(fleetText(rows, { self: "me", finished: true })).toContain("old-too");
    expect(shown.map(({ agent, finished }) => [agent.id, finished])).toEqual([
      ["me", 0],
      ["mine", 0],
      ["other", 3],
      ["kept", 0],
      ["busy", 0],
      ["asks", 0],
    ]);
  });

  it("lists others in a line each, and its own family in full", () => {
    const rows = [
      makeAgent({ id: "parent-1", createdAt: 100, task: "the parent's task" }),
      makeAgent({ id: "me", parentId: "parent-1", createdAt: 110, task: "my task" }),
      makeAgent({ id: "mine", parentId: "me", createdAt: 120, task: "my child's task" }),
      makeAgent({ id: "stranger", createdAt: 90, status: "running", task: "a stranger's task" }),
    ];
    const text = fleetText(rows, { self: "me", finished: false });
    expect(text).toContain("task: the parent's task");
    expect(text).toContain("task: my task");
    expect(text).toContain("task: my child's task");
    expect(text).toContain("stranger\t[running]\tstranger · ");
    expect(text).not.toContain("a stranger's task");
  });

  it("fits in one answer on Antigravity, keeping its family and those that ask first", () => {
    const rows = [
      makeAgent({ id: "me", createdAt: 10 }),
      makeAgent({ id: "mine", parentId: "me", createdAt: 11 }),
      makeAgent({ id: "asks", createdAt: 5, needsYou: "question" }),
      ...Array.from({ length: 300 }, (_, i) =>
        makeAgent({
          id: `busy-${String(i).padStart(3, "0")}`,
          name: `A busy agent with a long name, number ${i}`,
          createdAt: 1000 + i,
          status: "running",
        }),
      ),
    ];
    const room = answerRoom("antigravity");
    const text = fleetText(rows, { self: "me", finished: false, room });
    expect(bytesOf(text)).toBeLessThanOrEqual(room.bytes);
    expect(text).toContain("me (you)");
    expect(text).toContain("task: task for mine");
    expect(text).toContain("asks\t[idle]");
    expect(text).toContain("busy-299");
    expect(text).toMatch(/\d+ more agents are left out, as they would not fit in one answer/);
    expect(text).toContain('{"search": "words"}');
    const wide = fleetText(rows, { self: "me", finished: false, room: answerRoom("anthropic") });
    expect(wide.length).toBeGreaterThan(text.length);
    const many = [
      ...rows,
      ...Array.from({ length: 2000 }, (_, i) => makeAgent({ id: `done-${i}`, createdAt: i })),
    ];
    const pi = answerRoom("anthropic");
    const everyone = fleetText(many, { self: "me", finished: true, room: pi });
    expect(bytesOf(everyone)).toBeLessThanOrEqual(pi.bytes);
    expect(everyone.split("\n").length).toBeLessThanOrEqual(pi.lines);
    expect(everyone).toContain("me (you)");
  });

  it("shows one agent by its first characters with those below it, or those a search finds", () => {
    const rows = [
      makeAgent({ id: "abc12345-1", createdAt: 10, task: "x".repeat(1000) }),
      makeAgent({ id: "kid-1", parentId: "abc12345-1", createdAt: 11, status: "stopped" }),
      makeAgent({
        id: "abd-2",
        createdAt: 12,
        name: "Fix the Gmail search",
        model: "antigravity/gemini-4-neon",
      }),
      makeAgent({ id: "me", createdAt: 13 }),
    ];
    const one = fleetText(rows, { self: "me", finished: false, id: "abc12345" });
    expect(one).toContain("abc12345-1\t[idle]");
    expect(one).toContain("x".repeat(1000));
    expect(one).toContain("  kid-1\t[stopped]");
    expect(one).not.toContain("abd-2");
    expect(fleetText(rows, { self: "me", finished: false, id: "ab" })).toBe(
      "2 agents begin with ab: abc12345-1, abd-2.",
    );
    expect(fleetText(rows, { self: "me", finished: false, id: "zz" })).toContain("No agent zz");
    const found = fleetText(rows, { self: "me", finished: false, search: "gmail GEMINI" });
    expect(found).toContain("1 agent matches");
    expect(found).toContain("abd-2\t[idle]\tFix the Gmail search");
    expect(fleetText(rows, { self: "me", finished: false, search: "kid" })).toContain(
      "started by abc12345-1",
    );
  });

  it("finds an agent by the first eight characters of its id, when only one begins so", async () => {
    const ids = ["abcdef12-0000", "abcdef12-1111", "0123abcd-2222"];
    const rows = ids.map((id) => makeAgent({ id }));
    const control = {
      agent: async (_owner: string, id: string) => rows.find((row) => row.id === id),
      listAgents: async () => rows,
    };
    const named = await Promise.all(
      ["abcdef12-0000", "0123ABCD", "abcdef12", "0123abc", "nobody"].map((asked) =>
        agentIdFor(control, "ada", asked),
      ),
    );
    expect(named).toEqual(["abcdef12-0000", "0123abcd-2222", undefined, undefined, undefined]);
  });

  it("renders the same short fleet with an older Control and counts a wide finished subtree once", async () => {
    const rows = [
      makeAgent({ id: "root" }),
      ...Array.from({ length: 905 }, (_, i) => makeAgent({ id: `child-${i}`, parentId: "root" })),
    ];
    const old = {
      fleetText: async () => {
        throw new Error('The RPC receiver does not implement the method "fleetText".');
      },
      listAgents: async () => rows,
      planLimits: async () => ({ at: 0, windows: [], plans: {} }),
    };
    const forAgent = { self: "child-0", finished: false };
    const result = await readFleet(old, "ada", forAgent);
    expect(result).toBe(fleetText(rows, forAgent));
    expect(result).toContain("904 finished");
    expect(result).toContain("child-0 (you)");
    expect(result).not.toContain("child-1");
    expect(await readFleet(old, "ada")).toBe(fleetText(rows));
  });

  it("collects descendants post-order (deepest children first) without looping on cycles", () => {
    const rows = [
      { id: "root", parentId: undefined },
      { id: "c1", parentId: "root" },
      { id: "c2", parentId: "root" },
      { id: "gc1", parentId: "c1" },
      { id: "cycA", parentId: "cycB" },
      { id: "cycB", parentId: "cycA" },
    ];
    expect(collectDescendants(rows, "root")).toEqual(["gc1", "c1", "c2", "root"]);
    expect(collectDescendants(rows, "cycA")).toEqual(["cycB", "cycA"]);
  });
});

describe("why a run failed", () => {
  it("names memory when the host kept stopping", () => {
    const detail = "The host stopped while the model was answering, on attempt 6";
    const failure = explainRunFailure({ reason: "interrupted", detail });
    expect(failure.reason).toBe("interrupted");
    expect(failure.detail).toMatch(/^Probably out of memory; .*128 MB/);
    expect(failure.detail).toContain(detail);
    expect(explainReason("restart_limit")).toMatch(/^restart_limit: probably out of memory/);
  });

  it("leaves other failures as they are", () => {
    expect(explainRunFailure({ reason: "model_error", detail: "401" })).toEqual({
      reason: "model_error",
      detail: "401",
    });
    expect(explainRunFailure({ reason: "aborted" })).toEqual({ reason: "aborted" });
    expect(explainReason("aborted")).toBe("aborted");
  });
});
