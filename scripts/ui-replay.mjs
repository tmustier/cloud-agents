// Plays what the explorer of scripts/test-ui.mjs did once more, from its trace.
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, writeFileSync } from "node:fs";
import { availableParallelism, tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import { createInterface } from "node:readline";

const root = join(import.meta.dirname, "..");
export const bombadil = join(root, "node_modules/.bin/bombadil");
export const rules = join(root, "test/ui/page.rules.ts");
/** Below this width the page is laid out for a phone, as in web/page.css. */
const NARROW = 860;
/** And below this height, as of a phone on its side. */
const LOW = 500;

/** Has the clock of Node and of the page go on from `at`, as what there is to press says “In 3 hours” or “15:00”. */
function clockFrom(at) {
  const folder = mkdtempSync(join(tmpdir(), "ui-clock-"));
  const script = `{
    const Now = Date;
    const past = ${Date.now() - at};
    globalThis.Date = class Date extends Now {
      constructor(...given) {
        super(...(given.length === 0 ? [Now.now() - past] : given));
      }
      static now() {
        return Now.now() - past;
      }
    };
  }`;
  const [server, page] = ["clock.mjs", "clock.html"].map((name) => join(folder, name));
  writeFileSync(server, script);
  writeFileSync(page, `<script>${script}</script>`);
  return { NODE_OPTIONS: `--import ${server}`, PREVIEW_HEAD: page };
}

export async function preview({ width, height }, at) {
  const page = spawn(process.execPath, [join(root, "scripts/preview-page.mjs"), "0"], {
    cwd: root,
    env: {
      ...process.env,
      PREVIEW_MANY: "1",
      ...(at !== undefined && clockFrom(at)),
      ...((width < NARROW || height < LOW) && { PREVIEW_IPHONE: "misreports" }),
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

/** The states of a trace, one by one, as it can hold gigabytes of them. */
export async function* statesOf(trace) {
  const reading = spawn(bombadil, ["trace", "--json", trace], {
    stdio: ["ignore", "pipe", "inherit"],
  });
  const ended = once(reading, "close");
  for await (const line of createInterface({ input: reading.stdout })) {
    const { metadata } = JSON.parse(line);
    if (metadata) {
      yield metadata;
    }
  }
  const [exit] = await ended;
  if (exit !== 0) {
    throw new Error(`Could not read the trace: exit ${exit}`);
  }
}

/** The rule of `test/ui/replay.ts` that the last step breaks. */
const OVER = "replayGoesOn";
export const RULE = /^(\w+) was violated:/;
export const foundIn = (violation) =>
  /however at [\d:.]+[:,]\s*([\s\S]*)$/.exec(violation)?.[1]?.trim() ?? violation;
/** Splits what Bombadil said into the actions it took and the rules they broke. */
export const partsOf = (said) =>
  said
    .split(/\n(?:Test finished\b|Inspect the test results)/)[0]
    .split(/\n(?=\d+:\d\d\.\d{3} |\w+ was violated:)/)
    .map((text) => text.trim());

/** A trace names the arguments of our own actions otherwise than what the explorer takes. */
const asTaken = (action) =>
  action.Custom === undefined
    ? action
    : { Custom: { name: action.Custom.name, args: action.Custom.arguments } };
const nameOf = (action) => (typeof action === "object" ? (action.Custom?.name ?? "") : action);

/** What was done up to the first state that broke a rule, and where each step began. */
async function recording(trace) {
  const steps = [];
  let from;
  let size;
  let at;
  for await (const { action, state, violations, timestamp } of statesOf(trace)) {
    at ??= timestamp / 1000;
    const { pathname, hash } = new URL(state.url);
    if (action && !["Wait", "Settle", "ReplayComplete"].includes(nameOf(action))) {
      steps.push({ action: asTaken(action), from, size });
    }
    from = pathname + hash;
    size = action?.SetViewport ?? size;
    if (violations.length > 0) {
      return { steps, at, broke: violations.map(({ name }) => name) };
    }
  }
  return { steps, at, broke: [] };
}

const shownStep = ({ action }) => {
  if (typeof action === "string") {
    return action;
  }
  const { Custom: custom } = action;
  return custom === undefined
    ? JSON.stringify(action)
    : `${custom.name}(${custom.args.map((one) => JSON.stringify(one)).join(", ")})`;
};

/** Plays the steps `times` over in windows of their own, and says which rules each time broke. */
async function play(steps, { times, size, at, folder }) {
  const from = steps[0]?.from ?? "/";
  const spec = join(folder, `steps-${steps.length}-${Date.now()}.ts`);
  writeFileSync(
    spec,
    `export * from ${JSON.stringify(rules)};
     import { recorded, replayGoesOn } from ${JSON.stringify(join(root, "test/ui/replay.ts"))};
     export { replayGoesOn };
     export const useThePage = recorded(${JSON.stringify(steps.map(({ action }) => action))});`,
  );
  const { width, height } = steps[0]?.size ?? size;
  const results = [];
  const playOnce = async () => {
    // One of its own, as what is answered or archived there is so for the next that opens it.
    const { page, url } = await preview(size, at);
    const explorer = spawn(
      bombadil,
      ["browser", "test", "--headless", "--no-sandbox", "--no-screenshots"].concat(
        // agent-default (not a user rule): 2027-01-02 — several times what the steps took, for one that never ends.
        ["--time-limit", `${60 + steps.length * 2}s`, "--exit-on-violation"],
        ["--width", String(width), "--height", String(height)],
        ["--output-path", join(folder, `${Date.now()}-${results.length}-${Math.random()}.bin`)],
        [new URL(from, url).href, spec],
      ),
      { cwd: root, stdio: ["ignore", "pipe", "pipe"] },
    );
    let said = "";
    for (const stream of [explorer.stdout, explorer.stderr]) {
      stream.setEncoding("utf8").on("data", (text) => {
        said += text;
      });
    }
    await once(explorer, "close");
    page.kill();
    const parts = partsOf(said);
    const broken = parts.flatMap((text) => {
      const rule = RULE.exec(text)?.[1];
      return rule === undefined || rule === OVER ? [] : [{ rule, found: foundIn(text) }];
    });
    if (broken.length === 0 && !said.includes(`${OVER} was violated`)) {
      throw new Error(`The replay ended early: ${said.slice(-1000)}`);
    }
    return {
      broken,
      missed: [...said.matchAll(/ NotThere\((.*)\)$/gm)].map(([, step]) => JSON.parse(step)),
    };
  };
  let begun = 0;
  const windows = Math.min(times, Math.max(1, availableParallelism() - 1));
  await Promise.all(
    Array.from({ length: windows }, async () => {
      while (begun < times) {
        begun++;
        results.push(await playOnce());
      }
    }),
  );
  return results;
}

const broke = (results, wanted) =>
  results.filter(({ broken }) =>
    broken.some(({ rule }) => wanted.length === 0 || wanted.includes(rule)),
  );

/** The fewest steps that still break one of the rules: first the last so many, then without each of those in turn. */
async function shorten(steps, wanted, how) {
  let kept = steps;
  const breaks = async (some) => broke(await play(some, how), wanted).length > 0;
  for (let length = 4; length < steps.length; length *= 2) {
    const last = steps.slice(-length);
    console.log(`The last ${length} of ${steps.length} steps…`);
    if (await breaks(last)) {
      kept = last;
      break;
    }
  }
  for (let at = kept.length - 2; at >= 0; at--) {
    // The place a step began at only holds for the first one kept, which the page opens at.
    const without = kept.toSpliced(at, 1);
    if (await breaks(without)) {
      kept = without;
      console.log(`${kept.length} steps are enough…`);
    }
  }
  return kept;
}

/** Returns whether the steps in the trace broke a rule again. */
export async function replayTrace(trace, { times, width, height, isShort }) {
  const { steps, at, broke: wanted } = await recording(trace);
  const folder = mkdtempSync(join(tmpdir(), "ui-replay-"));
  const how = { times, size: { width, height }, at, folder };
  console.log(
    `${steps.length} steps${wanted.length > 0 ? `, which broke ${wanted.join(", ")}` : " that broke nothing"}.`,
  );
  const kept = isShort ? await shorten(steps, wanted, how) : steps;
  const results = await play(kept, how);
  const again = broke(results, wanted);
  const seen = new Map(
    results.flatMap(({ broken }) => broken.map(({ rule, found }) => [rule, found])),
  );
  for (const [rule, found] of seen) {
    console.log(`\n✗ ${rule}\n${found}`);
  }
  const missed = Map.groupBy(
    results.flatMap((one) => one.missed),
    (step) => step,
  );
  if (missed.size > 0) {
    console.log("\nNot there, so left out:");
    for (const [step, all] of missed) {
      console.log(`  ${all.length} of ${results.length} times: ${step}`);
    }
  }
  if (isShort) {
    console.log(`\nAt ${kept[0]?.from}:\n  ${kept.map(shownStep).join("\n  ")}`);
  }
  console.log(
    `\nBroken in ${again.length} of ${results.length} replays.${
      again.length === 0
        ? " It may hang on how fast the page was: try more --times, or this on GitHub's machines."
        : ""
    }`,
  );
  return seen.size > 0;
}
