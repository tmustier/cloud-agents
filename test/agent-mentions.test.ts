import { describe, expect, it } from "vite-plus/test";
import { agentIdOf, isOnMachine, linkAgents } from "../web/agent-ids.ts";

const ID = "3f2a9c1e-5b7d-4e8a-9c0f-1a2b3c4d5e6f";
const agents = [
  { id: ID },
  { id: "aaaa1111-0000-4000-8000-000000000001" },
  { id: "aaaa1111-0000-4000-8000-000000000002" },
];
const rows = agents;

describe("agents named in an answer", () => {
  it("are a whole id, or the start of exactly one known agent's", () => {
    expect(agentIdOf(ID, rows)).toBe(ID);
    expect(agentIdOf("3f2a9c1e", rows)).toBe(ID);
    expect(agentIdOf("aaaa1111", rows)).toBeUndefined();
    expect(agentIdOf("1f06842a", rows)).toBeUndefined();
    const unlisted = "0a0b0c0d-1111-4222-8333-444455556666";
    expect(agentIdOf(unlisted, rows)).toBe(unlisted);
  });

  it("become links outside code, addresses and links", () => {
    expect(linkAgents(`agent 3f2a9c1e found it; notes in ${ID}.`, rows)).toBe(
      `agent [3f2a9c1e](/a/${ID}) found it; notes in [${ID}](/a/${ID}).`,
    );
    const untouched = [
      "`3f2a9c1e` in code",
      "```\n3f2a9c1e\n```",
      `https://agents.example/a/${ID}`,
      `[the critique](/a/${ID})`,
      "commit 3f2a9c1e0",
      "aaaa1111 is two agents",
    ];
    for (const text of untouched) {
      expect(linkAgents(text, rows)).toBe(text);
    }
  });
});

it("knows an address that only opens on an agent's machine", () => {
  expect(isOnMachine("file:///cloud/agents/3f2a9c1e/bookings.md")).toBe(true);
  expect(isOnMachine("/workspace/todo.md")).toBe(true);
  expect(isOnMachine(`/a/${ID}`)).toBe(false);
  expect(isOnMachine("https://example.com/tmp/todo.md")).toBe(false);
});
