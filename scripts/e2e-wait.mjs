#!/usr/bin/env node
// Waits on the log of a live run (`npm run test:e2e > .wrangler/e2e.log 2>&1 &`) or of a release
// (`npm run release > .wrangler/release.log 2>&1 &`) until it needs something or ends: it prints the sign-in the run
// asks for, or its result. Usage: node scripts/e2e-wait.mjs [log] [--after-login]
// With --until-signed-in it also returns once the run needs none, for a run that wakes its agent by itself at the end.
import { existsSync, readFileSync, statSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import { stripVTControlCharacters } from "node:util";

const args = process.argv.slice(2);
const afterLogin = args.includes("--after-login");
const untilSignedIn = args.includes("--until-signed-in");
const log = args.find((arg) => !arg.startsWith("--")) ?? ".wrangler/e2e.log";
// agent-default (not a user rule): 2026-12-29 — a run writes something at least every few minutes.
const STALL_MS = 10 * 60_000;

// The shell may not yet have opened the redirect of a background npm run.
if (!existsSync(log)) {
  // agent-default (not a user rule): 2026-12-30 — allow one log polling interval for the redirect.
  await sleep(500);
  if (!existsSync(log)) {
    console.error(
      `No live test log at ${log}. Pass the path after > to node scripts/e2e-wait.mjs <log>.`,
    );
    process.exit(1);
  }
}

const read = () => stripVTControlCharacters(readFileSync(log, "utf8"));
const hasEnded = (text) =>
  / Test Files [^]*\n\s+Duration /.test(text) || /^release: (released|not released)\b/m.test(text);

if (untilSignedIn) {
  // agent-default (not a user rule): 2026-12-31 — how long the log of the run before may stand until the new one starts.
  for (let tries = 0; tries < 20 && hasEnded(read()); tries++) {
    await sleep(500);
  }
}

for (;;) {
  const text = read();
  const released = /^release: (released|not released)\b.*$/m.exec(text);
  if (released) {
    console.log(text.trimEnd().split("\n").slice(-40).join("\n"));
    process.exit(released[1] === "released" ? 0 : 1);
  }
  const asked = text.lastIndexOf("Waiting for a model sign-in.");
  const summary = text.lastIndexOf(" Test Files ");
  if (!afterLogin && asked > summary && !text.slice(asked).includes("] signed in")) {
    console.log(text.slice(asked).split("\n")[0]);
    process.exit(0);
  }
  if (untilSignedIn && summary === -1 && text.includes("] signed in")) {
    console.log("Signed in. The run goes on.");
    process.exit(0);
  }
  if (summary !== -1 && hasEnded(text.slice(summary))) {
    await sleep(1000);
    const ended = read();
    const failed = ended.lastIndexOf("Failed Tests");
    console.log(ended.slice(failed === -1 ? ended.lastIndexOf(" Test Files ") : failed - 8).trim());
    process.exit(
      /Tests\s+.*\bfailed\b/.test(ended.slice(ended.lastIndexOf(" Test Files "))) ? 1 : 0,
    );
  }
  const isInLine = text.trimEnd().split("\n").at(-1)?.startsWith("release: waiting: ");
  if (!isInLine && Date.now() - statSync(log).mtimeMs > STALL_MS) {
    console.log(
      `${log} has not changed for ${STALL_MS / 60_000} minutes. Its end:\n${text.slice(-3000)}`,
    );
    process.exit(1);
  }
  await sleep(500);
}
