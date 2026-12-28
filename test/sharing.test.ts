import { describe, expect, it } from "vite-plus/test";
import type { AgentRecord } from "../src/protocol.ts";
import { accessTo, forMember, mayCall, parseSharing } from "../src/sharing.ts";

const READS = [undefined, "transcript", "stream", "usage", "changes", "entries", "wait"] as const;
const OWNERS_GETS = ["terminal", "machine", "desktop", "watches", "schedules", "egress", "profile"];
const OWNERS_POSTS = [
  "sharing",
  "settings",
  "name",
  "compact",
  "skip",
  "stop",
  "archive",
  "restore",
  "seen",
  "pin",
  "desktop",
  "watches",
  "schedules",
  "checkpoint-sandbox",
  "use-previous-backup",
  "stop-sandbox",
  "something-new",
];

describe("who reaches an agent", () => {
  it("is its owner, and the other members only as it is shared", () => {
    expect(accessTo({ owner: "ada" }, "ada")).toBe("owner");
    expect(accessTo({ owner: "ada", sharing: "prompt" }, "ada")).toBe("owner");
    expect(accessTo({ owner: "ada" }, "bob")).toBeUndefined();
    expect(accessTo({ owner: "ada", sharing: "private" }, "bob")).toBeUndefined();
    expect(accessTo({ owner: "ada", sharing: "view" }, "bob")).toBe("view");
    expect(accessTo({ owner: "ada", sharing: "prompt" }, "bob")).toBe("prompt");
  });

  it("lets a member read what is shared, and write only where they may prompt", () => {
    for (const action of READS) {
      expect(mayCall("view", "GET", action)).toBe(true);
      expect(mayCall("prompt", "GET", action)).toBe(true);
    }
    for (const action of ["messages", "abort", "retry", "voice"]) {
      expect(mayCall("view", "POST", action)).toBe(false);
      expect(mayCall("prompt", "POST", action)).toBe(true);
      expect(mayCall("owner", "POST", action)).toBe(true);
    }
    for (const action of ["files", "voice"]) {
      expect(mayCall("view", "GET", action)).toBe(false);
      expect(mayCall("prompt", "GET", action)).toBe(true);
      expect(mayCall("owner", "GET", action)).toBe(true);
    }
  });

  it("keeps everything else with the owner, also what nobody has named yet", () => {
    const calls = [
      ...OWNERS_GETS.map((action) => ["GET", action] as const),
      ...OWNERS_POSTS.map((action) => ["POST", action] as const),
      ["PUT", "network"] as const,
      ["PUT", "profile"] as const,
      ["DELETE", undefined] as const,
      ["POST", undefined] as const,
      ["POST", "stream"] as const,
      ["GET", "messages"] as const,
    ];
    for (const [method, action] of calls) {
      expect(mayCall("view", method, action)).toBe(false);
      expect(mayCall("prompt", method, action)).toBe(false);
      expect(mayCall("owner", method, action)).toBe(true);
    }
  });

  it("reads a way of sharing, and nothing else as one", () => {
    expect(["private", "view", "prompt"].map(parseSharing)).toEqual(["private", "view", "prompt"]);
    expect(["", "public", "owner", undefined, null, 1].map(parseSharing)).toEqual(
      Array.from({ length: 6 }),
    );
  });

  it("gives a member the row without what is the owner's to see or answer", () => {
    const record: AgentRecord = {
      id: "a1",
      owner: "ada",
      requester: "ada",
      name: "Fix the login",
      task: "Fix the login",
      model: "anthropic/claude",
      createdAt: 1,
      updatedAt: 2,
      status: "waiting_approval",
      sandbox: true,
      pendingApprovals: 2,
      usageInput: 3,
      usageOutput: 4,
      usageCost: 0.5,
      sharing: "view",
      project: { id: "private", name: "Garden" },
      unread: true,
      needsYou: "approval",
      replies: ["Yes"],
      pinned: true,
      portals: [{ port: 5173, title: "Shop", path: "/" }],
      requestId: "r1",
    };
    expect(forMember(record, "prompt")).not.toHaveProperty("project");
    expect(forMember(record, "view")).toEqual({
      id: "a1",
      owner: "ada",
      requester: "ada",
      name: "Fix the login",
      task: "Fix the login",
      model: "anthropic/claude",
      createdAt: 1,
      updatedAt: 2,
      status: "waiting_approval",
      sandbox: true,
      pendingApprovals: 0,
      usageInput: 3,
      usageOutput: 4,
      usageCost: 0.5,
      sharing: "view",
      requestId: "r1",
      access: "view",
    });
  });
});
