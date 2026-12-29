import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vite-plus/test";
import { FIRST_SCRIPT } from "../src/web.ts";

it("allows the page the script that sets its colours, and no other within the page", () => {
  const html = readFileSync(join(import.meta.dirname, "..", "index.html"), "utf8");
  const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(([, code = ""]) => code);
  expect(
    scripts.map((code) => `sha256-${createHash("sha256").update(code).digest("base64")}`),
  ).toEqual([FIRST_SCRIPT]);
});
