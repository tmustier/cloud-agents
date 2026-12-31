import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import process from "node:process";
import { build } from "rolldown";
import { closeChrome, openInChrome } from "../test/chrome.ts";
import { examples } from "../test/ui/layout-cases.ts";
import type { Example } from "../test/ui/layout-cases.ts";
import { previewPage } from "./preview.ts";

const root = join(import.meta.dirname, "../test/ui");
const phone = readFileSync(join(root, "iphone.js"), "utf8");
const words = process.argv.slice(2).map((word) => word.toLowerCase());
const nameOf = ({ screen, width, height, scale, scheme, answers, keyboard }: Example) =>
  `${screen.name}, ${width}×${height} ${Math.round(scale * 100)}% ${scheme} ${answers}${keyboard ? " keyboard" : ""}`;
const remaining = (await examples()).filter((one) =>
  words.every((word) => nameOf(one).toLowerCase().includes(word)),
);
if (remaining.length === 0) {
  throw new Error(`No screen matches ${words.join(" ")}.`);
}
const {
  output: [chunk],
} = await build({
  input: join(root, "layout.ts"),
  platform: "browser",
  write: false,
  output: { format: "iife" },
});
if (chunk?.type !== "chunk") {
  throw new Error("Layout checks did not build");
}
const origin = await previewPage();
const shots = process.env["LAYOUT_SHOTS"];
const say = (line: string) => process.stdout.write(`${line}\n`);

let evidence: string | undefined;
function failuresFolder() {
  const checks = process.env["CHECK_DIR"];
  if (!checks) {
    return shots ?? ".wrangler/layout";
  }
  if (!evidence) {
    mkdirSync(checks, { recursive: true });
    evidence = mkdtempSync(join(checks, "test-layout-"));
    say(`Layout evidence: ${basename(evidence)}`);
  }
  return evidence;
}

async function check(one: Example): Promise<number> {
  const { screen, keyboard, width, height } = one;
  const first = `if (self === top) {${keyboard ? phone : ""}\n${chunk.code}\nwindow.layout.start(${JSON.stringify(one)});}`;
  const page = await openInChrome(`${origin}${screen.path}`, { width, height }, first, false);
  const found = new Set<string>();
  const title = nameOf(one);
  try {
    try {
      if (width < 860 || one.scale === 1.25) {
        await page.enableTouch();
      }
      const ready = (expected?: string) =>
        page.run(`window.layout.ready(${JSON.stringify(expected)})`);
      await ready(screen.open === undefined ? (screen.shows ?? keyboard) : undefined);
      if (screen.path === "/") {
        await page.run(
          `if (location.pathname !== '/') { history.pushState(null, '', '/'); dispatchEvent(new PopStateEvent('popstate')); }`,
        );
        await ready();
      }
      if (screen.open !== undefined) {
        await page.run(screen.open);
        await ready(screen.shows);
      }
      if (keyboard !== undefined) {
        await page.run(`document.querySelector(${JSON.stringify(keyboard)}).focus()`);
        await ready();
      }
      const { value } = await page.run("window.layout.check()");
      if (!Array.isArray(value)) {
        throw new Error("Missing checks");
      }
      for (const item of value) {
        found.add(String(item));
      }
    } catch (error) {
      found.add(String(error));
    }
    for (const line of page.said()) {
      if (line.includes("s: error:")) {
        found.add(line);
      }
    }
    const dir = found.size ? failuresFolder() : shots;
    if (dir !== undefined) {
      const name = `${title.replaceAll(/[^a-z0-9]+/gi, "-")}.png`;
      const image = await page.picture();
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, name), image);
      if (shots !== undefined && shots !== dir) {
        mkdirSync(shots, { recursive: true });
        writeFileSync(join(shots, name), image);
      }
      say([`${found.size ? "✗" : "✓"} ${title} — ${join(dir, name)}`, ...found].join("\n    "));
    } else {
      say(`✓ ${title}`);
    }
  } finally {
    await page.close();
  }
  return found.size;
}

// agent-default (not a user rule): 2026-12-30 — how many pages Chrome lays out together.
const SIDE_BY_SIDE = 3;
let broken = 0;
const count = remaining.length;
try {
  await Promise.all(
    Array.from({ length: SIDE_BY_SIDE }, async () => {
      for (let next = remaining.shift(); next !== undefined; next = remaining.shift()) {
        const faults = await check(next);
        if (faults > 0) {
          broken++;
        }
      }
    }),
  );
} finally {
  await closeChrome();
}
say(`${count} layouts, ${broken} broken.`);
process.exit(broken === 0 ? 0 : 1);
