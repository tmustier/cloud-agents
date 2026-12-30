// Opens every screen with invented agents while each answer takes its own time, and says what moved on it or loaded twice:
// npm run test:loads -- [words in the name of a screen]
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { createInterface } from "node:readline";
import { join } from "node:path";
import process from "node:process";
import { closeChrome, openInChrome } from "../test/chrome.ts";
import type { ChromePage } from "../test/chrome.ts";
import { SCREENS } from "../test/ui/screens.ts";
import type { Screen } from "../test/ui/screens.ts";
import { WATCH } from "../test/ui/watch-loads.ts";
import type { Seen } from "../test/ui/watch-loads.ts";

const root = join(import.meta.dirname, "..");
const PHONE = { width: 402, height: 874 };
const WIDE = { width: 1440, height: 900 };

const build = mkdtempSync(join(tmpdir(), "chat-loads-"));
const preview = spawn(process.execPath, [join(root, "scripts/preview-page.mjs"), "0"], {
  cwd: root,
  env: { ...process.env, TMPDIR: build, PREVIEW_MANY: "1" },
  stdio: ["ignore", "pipe", "pipe"],
});
process.on("exit", () => {
  preview.kill();
  rmSync(build, { recursive: true, force: true });
});
async function listen(): Promise<string> {
  let errors = "";
  preview.stderr.on("data", (text: Buffer) => {
    errors += text.toString();
  });
  for await (const line of createInterface({ input: preview.stdout })) {
    if (/^http:\/\/localhost:\d+$/.test(line)) {
      return line;
    }
  }
  throw new Error(`The preview couldn't start: ${errors}`);
}
const origin = await listen();

const seen = async (page: ChromePage): Promise<Seen> => {
  const { value } = await page.run("window.watching.settled()");
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- The page answers with what `WATCH` made.
  return value as Seen;
};

const goTo = (page: ChromePage, path: string) =>
  page.run(
    `window.watching.begin(); history.pushState(null, "", ${JSON.stringify(path)}); window.dispatchEvent(new PopStateEvent("popstate"))`,
  );

type Visit = "first" | "again" | "reopened";

async function visits(
  { from = "/archive", path, open, shows: expected }: Screen,
  size: typeof PHONE,
  order: number,
): Promise<Array<[Visit, Seen]>> {
  const page = await openInChrome(
    `${origin}${path}`,
    size,
    `window.loadOrder = ${order}; ${WATCH}`,
    false,
  );
  const shows = async (): Promise<Seen> => {
    if (open !== undefined) {
      await seen(page);
      await page.run(`window.watching.begin(); ${open}`);
    }
    const result = await seen(page);
    if (expected !== undefined) {
      await page.run(`window.watching.check(${JSON.stringify(expected)})`);
    }
    return result;
  };
  try {
    const first = await shows();
    await goTo(page, from);
    await seen(page);
    await goTo(page, path);
    const again = await shows();
    await page.reload();
    return [
      ["first", first],
      ["again", again],
      ["reopened", await shows()],
    ];
  } finally {
    await page.close();
  }
}

const words = process.argv.slice(2).join(" ").toLowerCase();
const say = (text: string) => process.stdout.write(`${text}\n`);
const DEVICES = { phone: PHONE, wide: WIDE };

async function check(screen: Screen, device: keyof typeof DEVICES): Promise<number> {
  const found = new Set<string>();
  for (const order of [1, 2]) {
    const seen = await visits(screen, DEVICES[device], order).catch((error: unknown) => {
      found.add(`could not be opened: ${String(error).slice(0, 400)}`);
      return [];
    });
    for (const [visit, { moved, loaders, texts }] of seen) {
      for (const { what, by } of moved) {
        found.add(`${visit}: ${what} moved ${by} px`);
      }
      if (loaders > 1) {
        found.add(`${visit}: ${loaders} loading at once (${texts.join(", ")})`);
      } else if (visit !== "first" && loaders > 0) {
        found.add(`${visit}: loads again what it showed before (${texts.join(", ")})`);
      }
    }
  }
  say([`${found.size === 0 ? "✓" : "✗"} ${screen.name}, ${device}`, ...found].join("\n    "));
  return found.size;
}

// agent-default (not a user rule): 2026-12-30 — how many screens load side by side.
const SIDE_BY_SIDE = 4;
const left = SCREENS.filter(({ name }) => name.toLowerCase().includes(words)).flatMap((screen) =>
  // What lies over a chat on a wide screen is behind the chat's title on a phone, and the same.
  (screen.open === undefined ? (["phone", "wide"] as const) : (["wide"] as const)).map(
    (device) => ({
      screen,
      device,
    }),
  ),
);
let broken = 0;
await Promise.all(
  Array.from({ length: SIDE_BY_SIDE }, async () => {
    for (let next = left.shift(); next !== undefined; next = left.shift()) {
      const found = await check(next.screen, next.device);
      broken += found;
    }
  }),
);
await closeChrome();
say(broken === 0 ? "Every screen loads still." : `${broken} broken.`);
process.exit(broken === 0 ? 0 : 1);
