// Runs the offline tests in slices side by side, each with a Worker, a Chrome and data of its own:
// npm run test:offline:fast -- [slices]
import { spawn } from "node:child_process";
import { once } from "node:events";
import { availableParallelism } from "node:os";
import { join } from "node:path";
import process from "node:process";
import { buildOffline } from "../offline/built.ts";

const slices = Number(process.argv[2] ?? availableParallelism());
const from = performance.now();
const build = await buildOffline();
const ends = await Promise.all(
  Array.from({ length: slices }, async (_, slice) => {
    const run = spawn(
      join(import.meta.dirname, "../node_modules/.bin/vp"),
      ["test", "run", "--test-timeout=60000", "--hook-timeout=240000"],
      {
        cwd: join(import.meta.dirname, ".."),
        env: {
          ...process.env,
          SUITE: "offline",
          OFFLINE_BUILD: build,
          OFFLINE_SLICE: `${slice}/${slices}`,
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
    const tests = /Tests .*/.exec(said)?.[0] ?? "no tests";
    console.log(`Slice ${slice}: ${tests}, ${Math.round((performance.now() - from) / 1000)} s`);
    if (code !== 0) {
      console.log(said);
    }
    return code;
  }),
);
process.exit(ends.every((code) => code === 0) ? 0 : 1);
