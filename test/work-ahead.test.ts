import { expect, it } from "vite-plus/test";
import { workAhead } from "../src/agent-rules.ts";
import { worksAhead } from "../src/work-ahead.ts";

it("tells half of the threads to work ahead, always the same ones, and no helper", () => {
  const ids = Array.from({ length: 2000 }, () => crypto.randomUUID());
  const told = ids.filter((id) => worksAhead(id, undefined));
  expect(told.length).toBeGreaterThan(850);
  expect(told.length).toBeLessThan(1150);
  expect(told.every((id) => worksAhead(id, undefined))).toBe(true);
  expect(ids.some((id) => worksAhead(id, "parent"))).toBe(false);
});

it("names the knowledge base only where there is one", () => {
  expect(workAhead(true)).toContain("knowledge base");
  expect(workAhead(false)).not.toContain("knowledge base");
});
