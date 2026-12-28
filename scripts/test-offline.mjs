// Runs the offline tests side by side, each run with a Worker, a Chrome and data of its own, and taking the next test
// that none has: npm run test:offline:fast -- [runs]
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { availableParallelism, tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import { buildOffline } from "../offline/built.ts";

const runs = Number(process.argv[2] ?? availableParallelism());
const from = performance.now();
const seconds = () => Math.round((performance.now() - from) / 1000);
const taken = mkdtempSync(join(tmpdir(), "offline-taken-"));
process.once("exit", () => rmSync(taken, { recursive: true, force: true }));
const build = await buildOffline();
const ends = await Promise.all(
  Array.from({ length: runs }, async () => {
    const run = spawn(
      join(import.meta.dirname, "../node_modules/.bin/vp"),
      ["test", "run", "--test-timeout=60000", "--hook-timeout=240000"],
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
      },
    );
    let said = "";
    for (const stream of [run.stdout, run.stderr]) {
      stream.setEncoding("utf8").on("data", (text) => {
        said += text;
      });
    }
    const [code] = await once(run, "close");
    const [, passed = "0"] = /Tests .*?(\d+) passed/.exec(said) ?? [];
    console.log(`${passed} passed${code === 0 ? "" : ", not all"}: ${seconds()} s`);
    if (code !== 0) {
      console.log(said);
    }
    return { code, passed: Number(passed) };
  }),
);
const passed = ends.reduce((sum, end) => sum + end.passed, 0);
console.log(`${passed} offline tests passed in ${seconds()} s`);
process.exit(ends.every(({ code }) => code === 0) ? 0 : 1);
