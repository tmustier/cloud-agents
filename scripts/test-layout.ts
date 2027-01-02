// npm run test:layout -- [words in the name of a case, such as: "on devices" focus]
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { availableParallelism } from "node:os";
import { basename, join } from "node:path";
import process from "node:process";
import { build } from "rolldown";
import { closeChrome, openInChrome } from "../test/chrome.ts";
import { examples } from "../test/ui/layout-cases.ts";
import { DEVICES } from "../test/ui/devices.ts";
import type { Example } from "../test/ui/layout-cases.ts";
import type { Device } from "../test/ui/devices.ts";
import { OPENED } from "../test/ui/written.ts";
import { isJsonObject } from "../src/parse.ts";
import { previewPage } from "./preview.ts";
import { ours } from "./shard.ts";

const root = join(import.meta.dirname, "../test/ui");
const phone = readFileSync(join(root, "iphone.js"), "utf8");
const words = process.argv.slice(2).map((word) => word.toLowerCase());
const nameOf = ({
  screen,
  width,
  height,
  scale,
  scheme,
  answers,
  keyboard,
  draft,
  isTour,
  writesOn,
  wasTurned,
}: Example) => {
  const more = `${keyboard ? " keyboard" : ""}${draft ? " draft" : ""}`;
  return writesOn !== undefined
    ? `${screen.name}, written in, ${writesOn.name}${wasTurned ? ", once turned" : ""}`
    : isTour
      ? `${screen.name}, on devices${more}`
      : `${screen.name}, ${width}×${height} ${Math.round(scale * 100)}% ${scheme} ${answers}${more}`;
};
const remaining = ours(
  (await examples()).filter((one) =>
    words.every((word) => nameOf(one).toLowerCase().includes(word)),
  ),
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

type Page = Awaited<ReturnType<typeof openInChrome>>;

const start = (one: Example) =>
  `if (self === top) {${one.keyboard || one.isTour || one.writesOn ? phone : ""}\n${chunk.code}\nwindow.layout.start(${JSON.stringify(one)});}`;

const readyIn = (page: Page) => (expected?: string) =>
  page.run(`window.layout.ready(${JSON.stringify(expected)})`);

async function arrive(page: Page, { screen, keyboard, draft }: Example): Promise<void> {
  const ready = readyIn(page);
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
    if (draft !== undefined) {
      await page.type(draft);
      await ready();
    }
  }
}

/** What is wrong on a page at rest: news can move its rows again between the wait for that and the look. */
async function faultsIn(page: Page, expression: string): Promise<Array<string>> {
  const look = async () => {
    const { value } = await page.run(expression);
    if (!Array.isArray(value)) {
      throw new Error("Missing checks");
    }
    return value.map(String);
  };
  const found = await look();
  if (found.length === 0) {
    return found;
  }
  await readyIn(page)();
  return look();
}

// agent-default (not a user rule): 2027-01-02 — how long what lies over the page may take to slide away.
const LEAVES_MS = 2000;

/** What is open over the page goes when a finger taps beside it: with no other way out in sight, the app seems frozen. */
async function trappedIn(page: Page): Promise<Array<string>> {
  const { value: at } = await page.run("window.layout.besideWhatIsOpen()");
  if (!isJsonObject(at)) {
    return [];
  }
  await page.touch("touchStart", Number(at["x"]), Number(at["y"]));
  await page.touch("touchEnd");
  const { value: isGone } = await page.run(`window.layout.leaves(${LEAVES_MS})`);
  return isGone === true ? [] : [`A tap beside ${String(at["name"])} doesn't close it`];
}

const errorsIn = (page: Page) => page.said().filter((line) => line.includes("s: error:"));

function save(title: string, image: Buffer, isBroken: boolean): string {
  const name = `${title.replaceAll(/[^a-z0-9]+/gi, "-")}.png`;
  const dir = isBroken ? failuresFolder() : shots;
  for (const folder of new Set([dir, shots])) {
    if (folder !== undefined) {
      mkdirSync(folder, { recursive: true });
      writeFileSync(join(folder, name), image);
    }
  }
  return dir === undefined ? "" : ` — ${join(dir, name)}`;
}

async function report(title: string, page: Page, found: Iterable<string>): Promise<boolean> {
  const faults = [...found];
  const isBroken = faults.length > 0;
  const saved = isBroken || shots !== undefined ? save(title, await page.picture(), isBroken) : "";
  say([`${isBroken ? "✗" : "✓"} ${title}${saved}`, ...faults].join("\n    "));
  return isBroken;
}

/** One size, opened anew. */
async function check(one: Example): Promise<boolean> {
  const { screen, width, height } = one;
  const page = await openInChrome(`${origin}${screen.path}`, { width, height }, start(one), false);
  const isTouched = width < 860 || one.scale === 1.25;
  try {
    const found = new Set<string>();
    try {
      if (isTouched) {
        await page.enableTouch();
      }
      await arrive(page, one);
      for (const fault of await faultsIn(page, "window.layout.check()")) {
        found.add(fault);
      }
      if (isTouched && found.size === 0 && shots === undefined) {
        for (const fault of await trappedIn(page)) {
          found.add(fault);
        }
      }
    } catch (error) {
      found.add(String(error));
    }
    errorsIn(page).forEach((line) => found.add(line));
    return await report(nameOf(one), page, found);
  } finally {
    await page.close();
  }
}

/** Opened once, then turned, folded and resized from one device to the next, as a screen that is on show is. */
async function tour(one: Example): Promise<boolean> {
  const { screen, width, height } = one;
  const page = await openInChrome(
    `${origin}${screen.path}`,
    { width, height, insets: DEVICES[0]?.insets },
    start(one),
    false,
  );
  let isBroken = false;
  try {
    await page.enableTouch();
    try {
      await arrive(page, one);
    } catch (error) {
      return await report(nameOf(one), page, [String(error)]);
    }
    let said = 0;
    for (const device of DEVICES) {
      await page.resize(device);
      const found = new Set<string>();
      try {
        await readyIn(page)();
        for (const fault of await faultsIn(
          page,
          `window.layout.checkOn(${JSON.stringify(device)})`,
        )) {
          found.add(fault);
        }
      } catch (error) {
        found.add(String(error));
      }
      const errors = errorsIn(page);
      errors.slice(said).forEach((line) => found.add(line));
      said = errors.length;
      isBroken = (await report(`${nameOf(one)}, ${device.name}`, page, found)) || isBroken;
    }
    return isBroken;
  } finally {
    await page.close();
  }
}

/** Of `iphone.js`: what a real iPhone said of its keyboard once it had been turned. */
const MISREPORTS = ["bar", "screen", "other side", "nonsense"];
const ONCE_TURNED = [...MISREPORTS, "none"];

const OPENED_TO_WRITE = new Set(OPENED.map(({ name }) => name));

/** Each field of a screen in turn, as a finger finds it. */
async function write(one: Example, device: Device): Promise<boolean> {
  const { screen } = one;
  const page = await openInChrome(`${origin}${screen.path}`, device, start(one), false);
  const title = nameOf(one);
  let isBroken = false;
  const isPhone = Math.min(device.width, device.height) < 500;
  // What is true comes last once it was turned, so that the page can't know it from before.
  const reports = one.wasTurned
    ? [...ONCE_TURNED, undefined]
    : [undefined, ...(isPhone ? MISREPORTS : [])];
  const see = async (field: string) => {
    for (const misreport of reports) {
      await page.run(
        `dispatchEvent(new CustomEvent("misreport", { detail: ${JSON.stringify(misreport)} }))`,
      );
      const found = await faultsIn(page, "window.layout.checkWritten()");
      const told = misreport === undefined ? "" : `, iOS says ${misreport}`;
      isBroken = (await report(`${title}: ${field}${told}`, page, found)) || isBroken;
    }
    await page.run(`dispatchEvent(new CustomEvent("misreport"))`);
  };
  try {
    await page.enableTouch();
    await arrive(page, one);
    if (one.wasTurned) {
      const { width, height, bars = 0 } = device;
      await page.resize({ width: height, height: width });
      await page.run(`window.browserBars = ${bars}`);
      await page.resize(device);
      await readyIn(page)();
    }
    const { value: hasFocus } = await page.run("window.layout.isWriting()");
    if (hasFocus === true) {
      await see("as it opens");
      if (screen.draft !== undefined) {
        await page.type(screen.draft);
      }
    }
    const { value: fields } = await page.run("window.layout.countWritable()");
    if (fields === 0 && OPENED_TO_WRITE.has(screen.name)) {
      throw new Error("There is nothing to write in");
    }
    for (let which = 0; which < Number(fields); which += 1) {
      const { value: at } = await page.run(`window.layout.aimAt(${which})`);
      if (!isJsonObject(at)) {
        throw new Error("Missing a field");
      }
      await page.touch("touchStart", Number(at["x"]), Number(at["y"]));
      await page.touch("touchEnd");
      if (device.bars !== undefined) {
        const found = await faultsIn(page, "window.layout.checkNotWritten()");
        isBroken = (await report(`${title}: ${String(at["name"])}`, page, found)) || isBroken;
        continue;
      }
      await see(String(at["name"]));
    }
    return isBroken;
  } catch (error) {
    return await report(title, page, [String(error)]);
  } finally {
    await page.close();
  }
}

const run = (one: Example): Promise<boolean> =>
  one.writesOn !== undefined ? write(one, one.writesOn) : one.isTour ? tour(one) : check(one);

// agent-default (not a user rule): 2027-01-01 — how many pages Chrome lays out together. They mostly wait, but with six on two processors a long list took over 8 s.
const SIDE_BY_SIDE = availableParallelism() + 1;
let broken = 0;
const count = remaining.length;
try {
  await Promise.all(
    Array.from({ length: SIDE_BY_SIDE }, async () => {
      for (let next = remaining.shift(); next !== undefined; next = remaining.shift()) {
        if (await run(next)) {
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
