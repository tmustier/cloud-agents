#!/usr/bin/env node
// Waits on the log of a live run (`npm run test:e2e > .wrangler/e2e.log 2>&1 &`) until it needs something or ends:
// it prints the sign-in the run asks for, or its result. Usage: node scripts/e2e-wait.mjs [log]
import { existsSync, readFileSync, statSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import { stripVTControlCharacters } from "node:util";

const log = process.argv[2] ?? ".wrangler/e2e.log";
// agent-default (not a user rule): 2026-12-29 — a run writes something at least every few minutes.
const STALL_MS = 10 * 60_000;

for (;;) {
  const read = () => stripVTControlCharacters(readFileSync(log, "utf8"));
  const text = existsSync(log) ? read() : "";
  const asked = text.lastIndexOf("Waiting for a model sign-in.");
  if (asked !== -1 && !text.slice(asked).includes("] signed in")) {
    console.log(text.slice(asked).split("\n")[0]);
    process.exit(0);
  }
  const summary = text.lastIndexOf(" Test Files ");
  if (summary !== -1 && /\n\s+Duration /.test(text.slice(summary))) {
    await sleep(1000);
    const ended = read();
    const failed = ended.lastIndexOf("Failed Tests");
    console.log(ended.slice(failed === -1 ? ended.lastIndexOf(" Test Files ") : failed - 8).trim());
    process.exit(
      /Tests\s+.*\bfailed\b/.test(ended.slice(ended.lastIndexOf(" Test Files "))) ? 1 : 0,
    );
  }
  if (existsSync(log) && Date.now() - statSync(log).mtimeMs > STALL_MS) {
    console.log(
      `${log} has not changed for ${STALL_MS / 60_000} minutes. Its end:\n${text.slice(-3000)}`,
    );
    process.exit(1);
  }
  await sleep(500);
}
