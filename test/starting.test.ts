import { describe, expect, it } from "vite-plus/test";
import type { AgentRow } from "../clients/pi-roam/shared/agent-row.ts";
import { withStarting } from "../web/starting.ts";

const agent = (id: string, more: Partial<AgentRow> = {}): AgentRow => ({
  id,
  name: id,
  task: id,
  model: "m",
  status: "running",
  pendingApprovals: 0,
  usageCost: 0,
  createdAt: 1000,
  updatedAt: 1000,
  ...more,
});

describe("withStarting", () => {
  const listed = [agent("a", { requestId: "new:key:1" })];

  it("puts an agent the list does not have yet before the others", () => {
    const row = agent("starting-b");
    expect(withStarting(listed, [{ row }])).toEqual([row, ...listed]);
    expect(withStarting(listed, [{ row, requestId: "new:other:1" }])).toEqual([row, ...listed]);
  });

  it("labels rows without a name, including while starting, without changing the stored list", () => {
    const blank = agent("b", { name: "  " });
    const start = agent("starting-c", { name: "" });
    const rows = withStarting([...listed, blank], [{ row: start }]);
    expect(rows.map(({ name }) => name)).toEqual(["Unnamed thread", "a", "Unnamed thread"]);
    expect(rows[1]).toBe(listed[0]);
    expect(blank.name).toBe("  ");
    expect(start.name).toBe("");
  });

  it("shows an agent once when the list has it, by its id or before the answer that names it", () => {
    expect(withStarting(listed, [{ row: agent("a") }])).toBe(listed);
    expect(withStarting(listed, [{ row: agent("starting-a"), requestId: "new:key:1" }])).toBe(
      listed,
    );
  });
});
