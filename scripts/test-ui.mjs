// npm run test:ui -- [seconds] [width] [height]
// npm run test:ui -- --reproduce trace.bin [width] [height]
import { spawn } from "node:child_process";
import { once } from "node:events";
import { cpSync, existsSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import process from "node:process";
import { createInterface } from "node:readline";
import { parseArgs } from "node:util";

const root = join(import.meta.dirname, "..");
const {
  values: { reproduce },
  positionals,
} = parseArgs({
  allowPositionals: true,
  options: { reproduce: { type: "string" } },
});
// agent-default (not a user rule): 2026-12-28 — a phone's screen, for as long as it took to find the first bugs.
const seconds = reproduce === undefined ? (positionals.shift() ?? "120") : undefined;
const [width = "402", height = "780"] = positionals;
const LAST_ACTIONS = 6;
const run = mkdtempSync(join(tmpdir(), "test-ui-"));
const trace = join(run, "trace.bin");
const started = performance.now();

const page = spawn(process.execPath, [join(root, "scripts/preview-page.mjs"), "0"], {
  cwd: root,
  stdio: ["ignore", "pipe", "inherit"],
});
process.on("exit", () => page.kill());
let url;
for await (const line of createInterface({ input: page.stdout })) {
  if (/^http:\/\/localhost:\d+$/.test(line)) {
    url = line;
    break;
  }
}
if (url === undefined) {
  throw new Error("The preview failed to start");
}
const explorer = spawn(
  join(root, "node_modules/.bin/bombadil"),
  ["browser", "test", "--headless", "--no-sandbox"].concat(
    reproduce === undefined ? ["--time-limit", `${seconds}s`] : ["--reproduce", reproduce],
    ["--width", width, "--height", height, "--output-path", trace],
    [`${url}/`, join(root, "test/ui/page.rules.ts")],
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
for (const block of said.split(/\n(?=\d+:\d\d\.\d{3} |\w+ was violated:)/)) {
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
  const found = /however at [\d:.]+:\s*([\s\S]*)$/.exec(text)?.[1]?.trim() ?? text;
  const key = `${rule}\n${found}`;
  broken.set(key, broken.get(key) ?? { rule, found, by: recent.slice(-LAST_ACTIONS) });
}
if (count > 0 && recent.every((action) => action.endsWith(" Waiting"))) {
  broken.set("onlyWaited", {
    rule: "aPageCanBeUsed",
    found: "The explorer could only wait. Did the page finish opening?",
    by: recent.slice(-LAST_ACTIONS),
  });
}
for (const { rule, found, by } of broken.values()) {
  console.log(`\n✗ ${rule}\n${found}\n  after\n    ${by.join("\n    ")}`);
}
console.log(`\n${count} actions in ${elapsed} s at ${width}×${height}: ${broken.size} broken.`);
if (count === 0 || (code !== 0 && broken.size === 0)) {
  console.error(`Error: UI explorer exited with ${signal ?? code}.`, said.slice(-2000));
}
const failed = broken.size > 0 || count === 0 || code !== 0;
const folder = failed ? join(process.env.CHECK_DIR ?? ".wrangler/checks", basename(run)) : run;
if (failed) {
  cpSync(run, folder, { recursive: true });
  writeFileSync(
    join(folder, "output.log"),
    `${said}\n${count} actions in ${elapsed} s at ${width}×${height}, exit ${signal ?? code}.\nReplay: npm run test:ui -- --reproduce ${join(folder, "trace.bin")} ${width} ${height}\n`,
  );
  console.log(`UI evidence: ${basename(run)}/output.log`);
}
if (existsSync(trace)) {
  const saved = join(folder, "trace.bin");
  console.log(`Look at each step: npx bombadil browser inspect ${saved}`);
  console.log(`Replay: npm run test:ui -- --reproduce ${saved} ${width} ${height}`);
}
process.exitCode = failed ? 1 : 0;
page.kill();
