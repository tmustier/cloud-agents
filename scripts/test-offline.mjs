// Runs the offline tests side by side, each run with a Worker, a Chrome and data of its own, and taking the next test
// that none has: npm run test:offline, or with what `vp test run` takes for some of them in one run, such as -- -t "email".
import { spawn } from "node:child_process";
import { randomInt } from "node:crypto";
import { once } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import { OFFLINE_HINT } from "../src/sandbox-usage.ts";
import { testWorkers } from "./test-workers.ts";
import { buildOffline } from "../offline/built.ts";

const some = process.argv.slice(2);
if (some.includes("--")) {
  console.error(
    'Extra "--" stops test filtering. Use one separator: npm run test:offline -- -t "email"',
  );
  process.exit(1);
}
const limit = process.constrainedMemory();
if (!some.length && limit && limit <= 2 * 2 ** 30 && existsSync("/run/sandbox-image")) {
  mkdirSync(OFFLINE_HINT, { recursive: true });
  console.log(
    "The full offline suite is slow at 2 GiB. The next sandbox backup will request at least 3 GiB for the next start.",
  );
}
const runs = some.length > 0 ? 1 : Number(process.env["OFFLINE_RUNS"] ?? testWorkers("offline"));
// A new order each time, so that a test which only passes after another one shows. The same for all runs, which take
// the next test from it.
const seed = process.env["OFFLINE_SEED"] ?? String(randomInt(1_000_000));
console.log(`Order ${seed}: OFFLINE_SEED=${seed} runs the tests in it again (workers: ${runs})`);
const from = performance.now();
const seconds = () => Math.round((performance.now() - from) / 1000);
const taken = mkdtempSync(join(tmpdir(), "offline-taken-"));
process.once("exit", () => rmSync(taken, { recursive: true, force: true }));
for (const ending of ["SIGINT", "SIGTERM"]) {
  process.once(ending, () => process.exit(1));
}
const pids = [];
process.once("exit", () => {
  for (const pid of pids) {
    process.kill(-pid, "SIGTERM");
  }
});
const build = await buildOffline();
const ends = await Promise.all(
  Array.from({ length: runs }, async (_, at) => {
    const run = spawn(
      join(import.meta.dirname, "../node_modules/.bin/vp"),
      [
        "test",
        "run",
        "--test-timeout=300000",
        "--hook-timeout=240000",
        "--sequence.shuffle.tests",
        "--reporter=default",
        "--reporter=json",
        `--outputFile.json=${join(taken, `run-${at}.json`)}`,
        `--sequence.seed=${seed}`,
        ...some,
      ],
      {
        cwd: join(import.meta.dirname, ".."),
        env: {
          ...process.env,
          SUITE: "offline",
          OFFLINE_BUILD: build,
          OFFLINE_TAKEN: taken,
          NO_COLOR: "1",
        },
        stdio: ["ignore", "pipe", "pipe"],
        // A process group of its own, so that its Worker and Chrome end with it when this is interrupted.
        detached: true,
      },
    );
    pids.push(run.pid);
    let said = "";
    for (const stream of [run.stdout, run.stderr]) {
      stream.setEncoding("utf8").on("data", (text) => {
        said += text;
      });
    }
    const [code] = await once(run, "close");
    pids.splice(pids.indexOf(run.pid), 1);
    const [, passed = "0"] = /Tests .*?(\d+) passed/.exec(said) ?? [];
    console.log(`${passed} passed${code === 0 ? "" : ", not all"}: ${seconds()} s`);
    if (code !== 0) {
      console.log(said);
    }
    return { code, passed: Number(passed) };
  }),
);
if (some.length === 0) {
  console.log(`The slowest:\n${slowest().join("\n")}`);
}
const passed = ends.reduce((sum, end) => sum + end.passed, 0);
console.log(`${passed} offline tests passed in ${seconds()} s`);
const status = ends.every(({ code }) => code === 0) ? 0 : 1;

/** The tests to look at first when the suite gets slow. */
function slowest() {
  // agent-default (not a user rule): 2027-01-01
  const SHOWN = 5;
  return readdirSync(taken)
    .filter((name) => name.endsWith(".json"))
    .flatMap((name) => JSON.parse(readFileSync(join(taken, name), "utf8")).testResults)
    .flatMap(({ assertionResults }) => assertionResults)
    .filter(({ duration }) => duration > 0)
    .toSorted((a, b) => b.duration - a.duration)
    .slice(0, SHOWN)
    .map(({ duration, title }) => `  ${Math.round(duration / 1000)} s ${title}`);
}
// What is written to a pipe goes out later, and `process.exit` drops the rest of it: https://nodejs.org/api/process.html#a-note-on-process-io
process.stdout.write("", () => process.exit(status));
