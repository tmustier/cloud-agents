// Opens every screen with invented agents while each answer takes its own time, and says what moved on it or loaded twice:
// npm run test:loads -- [words in the name of a screen]
import { spawn } from "node:child_process";
import { join } from "node:path";
import process from "node:process";
import { closeChrome, openInChrome } from "../test/chrome.ts";
import type { ChromePage } from "../test/chrome.ts";
import { SCREENS } from "../test/ui/screens.ts";
import type { Screen } from "../test/ui/screens.ts";
import { WATCH } from "../test/ui/watch-loads.ts";
import type { Seen } from "../test/ui/watch-loads.ts";

const PORT = 4178;
const root = join(import.meta.dirname, "..");
const PHONE = { width: 402, height: 874 };
const WIDE = { width: 1440, height: 900 };

const preview = spawn(process.execPath, [join(root, "scripts/preview-page.mjs"), String(PORT)], {
  cwd: root,
  stdio: ["ignore", "pipe", "ignore"],
});
process.on("exit", () => preview.kill());
for await (const chunk of preview.stdout) {
  if (String(chunk).includes(`localhost:${PORT}`)) {
    break;
  }
}
const origin = `http://localhost:${PORT}`;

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
  { from = "/archive", path, open }: Screen,
  size: typeof PHONE,
  order: number,
): Promise<Array<[Visit, Seen]>> {
  const page = await openInChrome(
    `${origin}${from}`,
    size,
    `window.loadOrder = ${order}; ${WATCH}`,
  );
  const shows = async () => {
    if (open !== undefined) {
      await page.run(open);
    }
    return seen(page);
  };
  try {
    await seen(page);
    await goTo(page, path);
    const first = await shows();
    await goTo(page, from);
    await seen(page);
    await goTo(page, path);
    const again = await shows();
    if (open !== undefined) {
      return [
        ["first", first],
        ["again", again],
      ];
    }
    await page.run(`location.assign(${JSON.stringify(path)})`);
    await page.run("new Promise((done) => setTimeout(done, 100))");
    return [
      ["first", first],
      ["again", again],
      ["reopened", await seen(page)],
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
    for (const [visit, { moved, loaders, texts }] of await visits(screen, DEVICES[device], order)) {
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
      broken += await check(next.screen, next.device);
    }
  }),
);
await closeChrome();
say(broken === 0 ? "Every screen loads still." : `${broken} broken.`);
process.exit(broken === 0 ? 0 : 1);
