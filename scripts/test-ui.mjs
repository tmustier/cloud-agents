// npm run test:ui -- [seconds] [width] [height] [--at /a/patches --press More --press 'Rename Security patches']
// npm run test:ui -- --reproduce trace.bin [width] [height]
// npm run test:ui -- --walk 20261230
import { execFileSync, spawn } from "node:child_process";
import { randomInt } from "node:crypto";
import { once } from "node:events";
import { cpSync, existsSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import process from "node:process";
import { createInterface } from "node:readline";
import { parseArgs } from "node:util";
import { SCREENS } from "../test/ui/screens.ts";

const compare = (a, b) => a.localeCompare(b);
const root = join(import.meta.dirname, "..");
const {
  values: { reproduce, at, press, walk: seed },
  positionals,
} = parseArgs({
  allowPositionals: true,
  options: {
    reproduce: { type: "string" },
    walk: { type: "string" },
    at: { type: "string", default: "/" },
    press: { type: "string", multiple: true, default: [] },
  },
});
if (reproduce !== undefined && press.length > 0) {
  throw new Error("Choose either --reproduce with a trace or --press for a sequence of taps");
}
// agent-default (not a user rule): 2026-12-28 — a phone's screen, for as long as it took to find the first bugs.
const seconds = reproduce === undefined ? (positionals.shift() ?? "120") : undefined;
const [width = "402", height = "780"] = positionals;
const LAST_ACTIONS = 6;
/** Below this width the page is laid out for a phone, as in web/page.css. */
const NARROW = 860;
async function preview(phone) {
  const page = spawn(process.execPath, [join(root, "scripts/preview-page.mjs"), "0"], {
    cwd: root,
    env: {
      ...process.env,
      PREVIEW_MANY: "1",
      ...(phone && { PREVIEW_IPHONE: "1" }),
    },
    stdio: ["ignore", "pipe", "inherit"],
  });
  process.on("exit", () => page.kill());
  for await (const line of createInterface({ input: page.stdout })) {
    if (/^http:\/\/localhost:\d+$/.test(line)) {
      return { page, url: line };
    }
  }
  throw new Error("The preview failed to start");
}

if (seed !== undefined || process.argv.length === 2) {
  if (
    seed !== undefined &&
    (!/^\d+$/.test(seed) || !Number.isSafeInteger(Number(seed)) || reproduce || press.length > 0)
  ) {
    throw new Error("Use --walk with a numeric seed, without --reproduce or --press");
  }
  const { walk } = await import("../test/ui/walk.ts");
  const first = await preview(true);
  try {
    process.exitCode = (await walk(
      first.url,
      seed === undefined ? randomInt(2 ** 31) : Number(seed),
    ))
      ? 0
      : 1;
  } finally {
    first.page.kill();
  }
}
if (seed !== undefined) {
  process.exit(process.exitCode);
}

// Bombadil starts its DevTools deadline at spawn, before a first-use Chrome download can finish.
const chrome = process.env.CHROME_PATH ?? "/usr/bin/google-chrome";
if (existsSync(chrome)) {
  execFileSync(chrome, ["--version"], { stdio: "inherit" });
}
const run = mkdtempSync(join(tmpdir(), "test-ui-"));
const trace = join(run, "trace.bin");
const started = performance.now();

const { page, url } = await preview(Number(width) < NARROW);
const start = new URL(at, url);
if (start.origin !== url) {
  throw new Error("--at needs a page in the preview, such as /a/patches");
}
const rules = join(root, "test/ui/page.rules.ts");
const spec = press.length === 0 && reproduce === undefined ? rules : join(run, "replay.ts");
if (spec !== rules) {
  writeFileSync(
    spec,
    `export * from ${JSON.stringify(rules)};
     import { replay, recorded } from ${JSON.stringify(join(root, "test/ui/replay.ts"))};
     export const useThePage = ${reproduce === undefined ? `replay(${JSON.stringify(press)})` : "recorded()"};`,
  );
}
const bombadil = join(root, "node_modules/.bin/bombadil");
const explorer = spawn(
  bombadil,
  ["browser", "test", "--headless", "--no-sandbox"].concat(
    reproduce === undefined ? ["--time-limit", `${seconds}s`] : ["--reproduce", reproduce],
    ["--width", width, "--height", height, "--output-path", trace],
    [start.href, spec],
  ),
  { cwd: root, stdio: ["ignore", "pipe", "pipe"] },
);
let said = "";
for (const stream of [explorer.stdout, explorer.stderr]) {
  stream.setEncoding("utf8").on("data", (text) => {
    said += text;
  });
}
const [code, signal] = await once(explorer, "close");
const elapsed = ((performance.now() - started) / 1000).toFixed(1);

const ACTION = /^\d+:\d\d\.\d{3} /;
const recent = [];
const broken = new Map();
let count = 0;
const delays = new Map();
const details = existsSync(trace) ? await coverage() : undefined;
const [steps] = said.split("\nTest finished after ");
for (const block of steps.split(/\n(?=\d+:\d\d\.\d{3} |\w+ was violated:)/)) {
  const text = block.trim();
  if (ACTION.test(text)) {
    count++;
    recent.push(text.split("\n")[0]);
    continue;
  }
  const rule = /^(\w+) was violated:/.exec(text)?.[1];
  if (rule === undefined) {
    continue;
  }
  const late = text.includes("was never true before");
  const found = late
    ? (delays.get(rule) ?? text)
    : (/however at [\d:.]+[:,]\s*([\s\S]*)$/.exec(text)?.[1]?.trim() ?? text);
  const key = late ? rule : `${rule}\n${found}`;
  broken.set(key, broken.get(key) ?? { rule, found, by: recent.slice(-LAST_ACTIONS) });
}
if (press.length > 0) {
  const played = recent.filter((action) => !action.endsWith(" Waiting"));
  console.log(played.join("\n"));
  if (!played.some((action) => action.endsWith(" ReplayComplete()"))) {
    broken.set("incomplete", {
      rule: "replayCompleted",
      found: `Could not finish the presses. Next: ${press[played.length] ?? "waiting for the last tap to land"}`,
      by: played.slice(-LAST_ACTIONS),
    });
  }
} else if (count > 0 && recent.every((action) => action.endsWith(" Waiting"))) {
  broken.set("onlyWaited", {
    rule: "aPageCanBeUsed",
    found: "The explorer could only wait. Did the page finish opening?",
    by: recent.slice(-LAST_ACTIONS),
  });
}
const findings = [...broken.values()].map(
  ({ rule, found, by }) => `\n✗ ${rule}\n${found}\n  after\n    ${by.join("\n    ")}`,
);
if (findings.length > 0) {
  console.log(findings.join("\n"));
}
console.log(`\n${count} actions in ${elapsed} s at ${width}×${height}: ${broken.size} broken.`);
if (count === 0 || (code !== 0 && broken.size === 0)) {
  console.error(`Error: UI explorer exited with ${signal ?? code}.`, said.slice(-2000));
}
const failed = broken.size > 0 || count === 0 || code !== 0;
const folder = failed ? join(process.env.CHECK_DIR ?? ".wrangler/checks", basename(run)) : run;
const saved = join(folder, "trace.bin");
const quote = (value) => `'${value.replaceAll("'", String.raw`'\''`)}'`;
const from = at === "/" ? "" : ` --at ${quote(at)}`;
const rerun =
  press.length > 0
    ? `${seconds} ${width} ${height}${from}${press.map((step) => ` --press ${quote(step)}`).join("")}`
    : `--reproduce ${quote(saved)} ${width} ${height}${from}`;
const replay = `Replay: npm run test:ui -- ${rerun}`;
if (failed) {
  cpSync(run, folder, { recursive: true });
  writeFileSync(
    join(folder, "output.log"),
    `${said}\n${findings.join("\n")}\n${count} actions in ${elapsed} s at ${width}×${height}, exit ${signal ?? code}.\n${replay}\n`,
  );
  console.log(`UI evidence: ${basename(run)}/output.log`);
}
if (existsSync(trace)) {
  if (details !== undefined) {
    showCoverage(details);
  }
  console.log(`Look at each step: npx bombadil browser inspect ${saved}`);
  console.log(replay);
}
if (failed) {
  process.exitCode = 1;
}
page.kill();

/** Read the trace after the run: keeping a running score on the page would change the state Bombadil explores. */
async function coverage() {
  const screens = new Set();
  const paths = new Set();
  const states = new Set();
  const seen = new Set();
  const pressed = new Set();
  const actions = new Map();
  const reading = spawn(bombadil, ["trace", "--json", trace], {
    stdio: ["ignore", "pipe", "inherit"],
  });
  const ended = once(reading, "close");
  for await (const line of createInterface({ input: reading.stdout })) {
    const { metadata } = JSON.parse(line);
    if (!metadata) {
      continue;
    }
    const cells = Object.fromEntries(metadata.snapshots.map(({ name, value }) => [name, value]));
    for (const { name } of metadata.violations) {
      const field = { aDialogLetsGo: "retiring" }[name];
      if (field !== undefined && typeof cells[field] === "string" && !delays.has(name)) {
        delays.set(name, cells[field]);
      }
    }
    const { visit, press, pressable, abstractLocation, lastAction } = cells;
    if (lastAction) {
      const name =
        typeof lastAction === "string"
          ? lastAction
          : (lastAction.Custom?.name ?? Object.keys(lastAction)[0]);
      actions.set(name, (actions.get(name) ?? 0) + 1);
    }
    const path = visit?.path.split("#")[0] ?? abstractLocation?.pathname;
    if (path === undefined) {
      continue;
    }
    paths.add(path);
    for (const name of visit?.screens ?? []) {
      screens.add(name);
    }
    for (const state of visit?.states ?? []) {
      states.add(state);
    }
    for (const { label } of pressable ?? []) {
      seen.add(`${path}: ${label}`);
    }
    if (press) {
      pressed.add(`${press.where.split(" at ")[0]}: ${press.label}`);
    }
  }
  const [exit] = await ended;
  if (exit !== 0) {
    console.warn(`Could not read the trace: exit ${exit}`);
    return;
  }
  const missed = SCREENS.map(({ name }) => name).filter((name) => !screens.has(name));
  const untouched = [...seen].filter((one) => !pressed.has(one));
  return {
    paths: [...paths].sort(compare),
    screens: [...screens].sort(compare),
    missed,
    states: [...states].sort(compare),
    actions: Object.fromEntries(actions),
    pressed: [...pressed].sort(compare),
    untouched: untouched.sort(compare),
  };
}

function showCoverage(details) {
  const { missed, untouched, paths, screens, pressed } = details;
  const report = join(folder, "coverage.json");
  writeFileSync(report, JSON.stringify(details, null, 2) + "\n");
  console.log(
    `${screens.length}/${SCREENS.length} sample screens, ${paths.length} paths. Pressed ${pressed.length} distinct labels by path; ${untouched.length} seen but not pressed. ${details.states.join(", ")}.`,
  );
  if (missed.length > 0) {
    console.log(`Not reached: ${missed.join("; ")}.`);
  }
  console.log(`Coverage: ${report}`);
}
