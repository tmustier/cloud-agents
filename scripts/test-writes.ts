import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import { Worker } from "node:worker_threads";
import { build } from "rolldown";
import { closeChrome, openInChrome } from "../test/chrome.ts";
import { OPENINGS } from "../test/ui/write-screens.ts";
import type { Control, Mode, Observation, Opening } from "../test/ui/write-screens.ts";

const say = (text: string) => process.stdout.write(`${text}\n`);
const scratch = mkdtempSync(join(tmpdir(), "test-writes-"));
process.on("exit", () => rmSync(scratch, { recursive: true, force: true }));
const {
  output: [observer],
} = await build({
  input: "test/ui/watch-writes.ts",
  write: false,
  output: { format: "iife" },
});
if (observer?.type !== "chunk") {
  throw new Error("The observer did not build");
}
const script = observer.code;

/** A preview with a fresh set of agents and credentials, but the very same page build. */
async function preview(folder?: string) {
  const server = new Worker(join(import.meta.dirname, "preview-page.mjs"), {
    argv: ["0"],
    workerData: { folder },
    env: { ...process.env, TMPDIR: scratch, PREVIEW_MANY: "1" },
  });
  const built = await new Promise<{ origin: string; folder: string }>((resolve, reject) => {
    server.once("message", resolve);
    server.once("error", reject);
    server.once("exit", (status) => reject(new Error(`The preview exited with ${status}`)));
  });
  const setup = async (path: string, body: Record<string, string>, method = "PUT") => {
    const answer = await fetch(`${built.origin}/api/${path}`, {
      method,
      body: JSON.stringify(body),
    });
    if (!answer.ok) {
      throw new Error(`Could not prepare ${path}`);
    }
  };
  await Promise.all([
    setup("connectors/sample", { url: "https://example.com/mcp", access: "read", auth: "oauth" }),
    setup("credentials/e2b", { key: "sample" }),
    setup("profiles", { name: "work" }, "POST"),
    setup("providers", { name: "Test provider", key: "sample" }, "POST"),
  ]);
  await setup("connectors/sample", {}, "POST");
  return { ...built, close: () => server.terminate() };
}

type Visit = { screen: Opening; steps: Array<Control>; mode: Mode };
const shared = await preview();
async function visit({ screen, steps, mode }: Visit): Promise<Observation> {
  const privateCopy = await preview(shared.folder);
  const size = screen.wide ? { width: 1440, height: 900 } : { width: 402, height: 874 };
  try {
    const page = await openInChrome(
      privateCopy.origin + (screen.path === "/" ? "/archive" : screen.path),
      size,
      script,
      false,
    );
    try {
      await page.run(`window.writing.ready(${JSON.stringify(screen)})`);
      if (screen.open !== undefined) {
        await page.run(screen.open);
      }
      const { value } = await page.run(
        `window.writing.try(${JSON.stringify({ screen, steps, mode })})`,
      );
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- The injected observer returns this to its driver.
      return value as Observation;
    } finally {
      await page.close();
    }
  } finally {
    await privateCopy.close();
  }
}

const words = process.argv.slice(2).join(" ").toLowerCase();
const paths = words.split("|").map((part) => part.split("→").map((one) => one.trim()));
function wanted(screen: Opening, steps: ReadonlyArray<Control>, complete = false) {
  return paths.some(
    ([name, ...labels]) =>
      screen.name.toLowerCase().includes(name ?? "") &&
      (!complete || steps.length >= labels.length) &&
      steps.every(({ label }, index) => label.toLowerCase().includes(labels[index] ?? "")),
  );
}
const openings = OPENINGS.filter((screen) => wanted(screen, []));
const queue: Array<Visit> = openings.map((screen) => ({ screen, steps: [], mode: "refused" }));
const tried = new Set<string>();
const unknown = new Set<string>();
const failures = new Map<string, Map<string, Set<Mode>>>();
let writes = 0;
let matched = false;
const describe = ({ screen, steps }: Visit) =>
  [screen.name, ...steps.map(({ label }) => label)].join(" → ");
const modes = process.env["PROBE_WRITES"] ? [] : (["offline", "timeout", "saved", "left"] as const);
async function check(next: Visit) {
  const where = describe(next);
  const { screen, steps, mode } = next;
  function fail(problem: string) {
    const issues = failures.get(where) ?? new Map<string, Set<Mode>>();
    issues.set(problem, (issues.get(problem) ?? new Set<Mode>()).add(mode));
    failures.set(where, issues);
    say(`✗ ${where}, ${mode}: ${problem}`);
  }
  try {
    const found = await visit(next);
    for (const problem of found.broken) {
      fail(problem);
    }
    for (const why of found.unknown) {
      unknown.add(
        why.includes("(device)") || why.includes("(disabled)") ? why : `${where}: ${why}`,
      );
    }
    if (found.requests.length !== 0) {
      if (mode === "refused") {
        writes++;
        matched ||= wanted(screen, steps, true);
        queue.push(...modes.map((test) => ({ screen, steps, mode: test })));
        say(`• ${where}: ${found.requests.join(", ")}`);
      }
    } else if (mode !== "refused") {
      fail("no write on replay");
    }
    const prior =
      mode === "saved"
        ? steps.map((step, index) => (index === steps.length - 1 ? { ...step, saved: true } : step))
        : steps;
    for (const one of found.controls) {
      const route = [...prior, one];
      if (!tried.has(one.key) && wanted(screen, route)) {
        tried.add(one.key);
        queue.push({ screen, steps: route, mode: "refused" });
      }
    }
    if (steps.length === 0 || process.env["TRACE_WRITES"]) {
      say(`  ${where}: ${found.controls.length} controls`);
    }
  } catch (error) {
    fail(String(error).split('"lineNumber"')[0]?.slice(0, 250) ?? "no trace");
  }
}

// agent-default (not a user rule): 2026-12-30 — browser contexts side by side on a small test machine.
const LANES = 4;
try {
  if (openings.length === 0) {
    throw new Error(`No screen matched ${words}`);
  }
  await run();
} finally {
  await closeChrome();
  await shared.close();
}
async function run() {
  const running = new Set<Promise<void>>();
  while (queue.length > 0 || running.size > 0) {
    while (running.size < LANES && queue.length > 0) {
      const next = queue.shift();
      if (next) {
        const done = check(next).finally(() => running.delete(done));
        running.add(done);
      }
    }
    await Promise.race(running);
  }
}
for (const skipped of [...unknown].sort()) {
  say(`? ${skipped}`);
}
for (const [where, problems] of failures) {
  say(`✗ ${where}`);
  for (const [why, seen] of problems) {
    say(`    ${[...seen].join(", ")}: ${why}`);
  }
}
say(
  `${openings.length} screens, ${tried.size} controls, ${writes} writes × ${modes.length + 1} ${modes.length ? "answers" : "answer"}: ${failures.size} broken. ${unknown.size} not judged.`,
);
if (!matched) {
  say(`No write matched ${words || "these screens"}.`);
}
if (failures.size > 0 || !matched) {
  process.exitCode = 1;
}
