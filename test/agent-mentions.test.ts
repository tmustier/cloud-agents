import { describe, expect, it } from "vite-plus/test";
import { agentIdOf, isOnMachine, ID_IN_TEXT } from "../web/agent-ids.ts";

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

  it("picks out ids from prose but not paths or longer words", () => {
    expect(`agent 3f2a9c1e found it; notes in ${ID}.`.split(ID_IN_TEXT)).toEqual([
      "agent ",
      "3f2a9c1e",
      " found it; notes in ",
      ID,
      ".",
    ]);
    expect(ID_IN_TEXT.test(`https://agents.example/a/${ID}`)).toBe(false);
    expect(ID_IN_TEXT.test("commit 3f2a9c1e0")).toBe(false);
  });
});

it("knows an address that only opens on an agent's machine", () => {
  expect(isOnMachine("file:///cloud/agents/3f2a9c1e/bookings.md")).toBe(true);
  expect(isOnMachine("/workspace/todo.md")).toBe(true);
  expect(isOnMachine(`/a/${ID}`)).toBe(false);
  expect(isOnMachine("https://example.com/tmp/todo.md")).toBe(false);
});
