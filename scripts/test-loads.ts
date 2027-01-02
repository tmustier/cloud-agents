// Opens every screen with invented agents while each answer takes its own time, and says what moved on it or loaded twice:
// npm run test:loads -- [words in the name of a screen]
import process from "node:process";
import { previewPage } from "./preview.ts";
import { ours } from "./shard.ts";
import { closeChrome, openInChrome } from "../test/chrome.ts";
import type { ChromePage } from "../test/chrome.ts";
import { SCREENS } from "../test/ui/screens.ts";
import type { Screen } from "../test/ui/screens.ts";
import { WATCH } from "../test/ui/watch-loads.ts";
import type { Seen } from "../test/ui/watch-loads.ts";

const PHONE = { width: 402, height: 874 };
const WIDE = { width: 1440, height: 900 };

const origin = await previewPage();

const seen = async (page: ChromePage, expected?: string): Promise<Seen> => {
  const { value } = await page.run(`window.watching.settled(${JSON.stringify(expected)})`);
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- The page answers with what `WATCH` made.
  return value as Seen;
};

const goTo = (page: ChromePage, path: string) =>
  page.run(
    `window.watching.begin(); history.pushState(null, "", ${JSON.stringify(path)}); window.dispatchEvent(new PopStateEvent("popstate"))`,
  );

type Visit = "first" | "again" | "reopened";

async function visits(
  { from = "/archive", path, open, isInPage, shows: expected }: Screen,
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
      await page.run(
        isInPage
          ? `(async () => { await ${open}; window.watching.begin(); })()`
          : `window.watching.begin(); ${open}`,
      );
    }
    return seen(page, expected);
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
  const late = new Set<Visit>();
  for (const order of [1, 2]) {
    const seen = await visits(screen, DEVICES[device], order).catch((error: unknown) => {
      found.add(`could not be opened: ${String(error).slice(0, 400)}`);
      return [];
    });
    for (const [visit, { moved, loaders, texts, isLate }] of seen) {
      if (isLate) {
        late.add(visit);
      }
      for (const { what, by } of moved) {
        found.add(`${visit}: ${what} moved ${by} px`);
      }
      if (loaders > 1) {
        found.add(`${visit}: ${loaders} loading at once (${texts.join(", ")})`);
      } else if (
        loaders > 0 &&
        (visit === "again" || (visit === "reopened" && !screen.isReadAgain))
      ) {
        found.add(`${visit}: loads again what it showed before (${texts.join(", ")})`);
      }
    }
  }
  const unjudged =
    late.size === 0
      ? ""
      : ` (${[...late].join(", ")}: an answer took too long, so what moved after that isn't judged)`;
  say(
    [`${found.size === 0 ? "✓" : "✗"} ${screen.name}, ${device}${unjudged}`, ...found].join(
      "\n    ",
    ),
  );
  return found.size;
}

// agent-default (not a user rule): 2026-12-30 — how many screens load side by side.
const SIDE_BY_SIDE = 4;
const left = ours(
  SCREENS.filter(({ name }) => name.toLowerCase().includes(words)).flatMap((screen) =>
    // What lies over a chat on a wide screen is behind the chat's title on a phone, and the same.
    (screen.open === undefined ? (["phone", "wide"] as const) : (["wide"] as const)).map(
      (device) => ({
        screen,
        device,
      }),
    ),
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
