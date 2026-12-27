import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vite-plus/test";

const MARKER =
  /^\/\/ (?:agent-rule \(not a user rule\): \d{4}-\d\d-\d\d — \S.{10,}|user-rule: \d{4}-\d\d-\d\d — ".+".*)$/;

it("says of every rule for agents whose it is, and why", () => {
  const lines = readFileSync(join(import.meta.dirname, "../src/agent-rules.ts"), "utf8").split(
    "\n",
  );
  const rules = lines.flatMap((line, at) =>
    line.startsWith("export const ") ? [{ line, marker: lines[at - 1] ?? "" }] : [],
  );
  expect(rules.length).toBeGreaterThan(0);
  expect(rules.filter(({ marker }) => !MARKER.test(marker))).toEqual([]);
});
