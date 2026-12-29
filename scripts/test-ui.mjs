// Explores the page with invented agents and says which rule of test/ui/page.rules.ts it broke, and by which presses:
// npm run test:ui -- [seconds] [width] [height]
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";

const root = join(import.meta.dirname, "..");
// agent-default (not a user rule): 2026-12-28 — a phone's screen, for as long as it took to find the first bugs.
const [seconds = "120", width = "402", height = "780"] = process.argv.slice(2);
const PORT = 4179;
const LAST_ACTIONS = 6;

const page = spawn(process.execPath, [join(root, "scripts/preview-page.mjs"), String(PORT)], {
  cwd: root,
  stdio: ["ignore", "pipe", "ignore"],
});
process.on("exit", () => page.kill());
for await (const chunk of page.stdout) {
  if (String(chunk).includes(`localhost:${PORT}`)) {
    break;
  }
}

const trace = join(mkdtempSync(join(tmpdir(), "test-ui-")), "trace.bin");
const explorer = spawn(
  join(root, "node_modules/.bin/bombadil"),
  ["browser", "test", "--headless", "--no-sandbox", "--time-limit", `${seconds}s`].concat(
    ["--width", width, "--height", height, "--output-path", trace],
    [`http://localhost:${PORT}/`, join(root, "test/ui/page.rules.ts")],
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

const ACTION = /^\d\d:\d\d\.\d{3} /;
const recent = [];
const broken = new Map();
let count = 0;
for (const block of said.split(/\n(?=\d\d:\d\d\.\d{3} |\w+ was violated:)/)) {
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
for (const { rule, found, by } of broken.values()) {
  console.log(`\n✗ ${rule}\n${found}\n  after\n    ${by.join("\n    ")}`);
}
console.log(`\n${count} actions in ${seconds} s at ${width}×${height}: ${broken.size} broken.`);
console.log(`Look at each step: npx bombadil browser inspect ${trace}`);
if (count === 0 || (code !== 0 && broken.size === 0)) {
  console.error(`Error: UI explorer exited with ${signal ?? code}.`, said.slice(-2000));
}
process.exit(broken.size > 0 || count === 0 ? 1 : (code ?? 0));
