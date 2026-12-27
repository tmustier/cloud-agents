import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { expect, it } from "vite-plus/test";

it("starts with Node alone, which finds a file only by its whole name", () => {
  const cli = join(import.meta.dirname, "../cli/cloud-agents.ts");
  expect(execFileSync(process.execPath, [cli, "help"], { encoding: "utf8" })).toContain(
    "cloud-agents <command>",
  );
});
