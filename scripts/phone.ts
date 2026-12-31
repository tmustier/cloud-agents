// An iPhone simulator to try the page on, rented from Limrun by the minute: npm run phone -- help
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import process from "node:process";
import { setTimeout as sleep } from "node:timers/promises";
import { parseArgs } from "node:util";
import { isJsonObject } from "../src/parse.ts";

const HELP = `npm run phone -- <command>

  start <port>     an iPhone with the page of localhost:<port> open from its Home Screen, without Safari's bars.
                   --browser stays in Safari, --light leaves dark mode off
  drag <x> <y> <to x> <to y>   a finger that rests for --rest 0 ms, moves there in --ms 400, stays for --hold 0 ms and lets go
  shot <file.jpg>  a picture
  record           starts a recording, which shows each touch as a dot; stop <file.mp4> ends and saves it
  end              gives the iPhone back and says how long it was used and how many minutes are left

Anything else goes to \`lim ios\`, such as tap 32 92, type "hello", ax tree --json or --help.
Places are in points on a screen of 402 by 874, as in a picture.`;

const STATE = ".wrangler/phone.json";
const LIM = "lim@0.89.0";
// agent-default (not a user rule): 2026-12-30 — how long an iPhone that nobody uses, or that was forgotten, goes on costing.
const IDLE = "4m";
const LONGEST = "45m";
// agent-default (not a user rule): 2026-12-30 — how long the page and iOS may take to show what comes next.
const WAIT_MS = 20_000;
// agent-default (not a user rule): 2026-12-30 — how often a tap that iOS ignored is tried.
const TAPS = 3;
const FRAME_MS = 16;

type Action = { type: string; x?: number; y?: number; durationMs?: number };

/** A finger that goes from one place to another as slowly as a real one, so that the page follows it on the way. */
export function drag(
  [fromX, fromY, toX, toY]: readonly [number, number, number, number],
  ms: number,
  hold: number,
  rest = 0,
): Array<Action> {
  const steps = Math.max(1, Math.round(ms / FRAME_MS));
  const wait = { type: "wait", durationMs: FRAME_MS };
  return [
    { type: "touchDown", x: fromX, y: fromY },
    rest > 0 ? { type: "wait", durationMs: rest } : wait,
    ...Array.from({ length: steps }, (_, step) => {
      const way = (step + 1) / steps;
      return [
        { type: "touchMove", x: fromX + (toX - fromX) * way, y: fromY + (toY - fromY) * way },
        wait,
      ];
    }).flat(),
    ...(hold > 0 ? [{ type: "wait", durationMs: hold }] : []),
    { type: "touchUp", x: toX, y: toY },
  ];
}

function lim(...args: ReadonlyArray<string>): string {
  const { status, stdout, stderr } = spawnSync("npx", ["--yes", LIM, "ios", ...args], {
    encoding: "utf8",
    // The platform puts the real key, the secret LIMRUN_API_KEY, in requests to api.limrun.com.
    env: {
      ...process.env,
      LIM_API_KEY: process.env["LIMRUN_API_KEY"] ?? "set-by-cloud-agents",
      npm_config_loglevel: "error",
    },
  });
  if (status !== 0) {
    throw new Error(`lim ios ${args[0]} failed: ${stderr.trim() || stdout.trim()}`);
  }
  return stdout;
}

const perform = (actions: ReadonlyArray<Action>) => {
  const file = `${STATE}.actions.json`;
  writeFileSync(file, JSON.stringify(actions));
  lim("perform", "--file", file);
  rmSync(file);
};

const tap = (x: number, y: number) => lim("tap", String(x), String(y));

async function shows(words: string, waitMs = WAIT_MS): Promise<boolean> {
  const until = Date.now() + waitMs;
  while (!lim("ax", "tree", "--json").includes(words)) {
    if (Date.now() > until) {
      return false;
    }
    await sleep(300);
  }
  return true;
}

async function mustShow(words: string): Promise<void> {
  if (!(await shows(words))) {
    throw new Error(`The iPhone never showed “${words}”. See what it shows with: shot now.jpg`);
  }
}

/** Taps until the next sheet is there: Safari ignores a tap while it is still busy with the page or the sheet before. */
async function tapFor(words: string, x: number, y: number): Promise<void> {
  for (let tries = 0; tries < TAPS; tries += 1) {
    await sleep(700);
    tap(x, y);
    if (await shows(words, 4000)) {
      return;
    }
  }
  await mustShow(words);
}

/** Taps places, as Safari's sheets say of their elements that they are where they are not. */
async function openFromHomeScreen(): Promise<void> {
  await tapFor("Add to Bookmarks", 114, 816);
  await tapFor("View More", 200, 414);
  await tapFor("Add to Home Screen", 334, 780);
  await tapFor("Open as Web App", 154, 637);
  await sleep(700);
  tap(354, 100);
  await sleep(3000);
  tap(340, 222);
}

/** Which build the page there is, if it says so: two previews that should differ but are one show up by it. */
export async function pageAt(address: string): Promise<string | undefined> {
  try {
    const answer = await fetch(address);
    await answer.body?.cancel();
    return answer.headers.get("x-preview-build") ?? undefined;
  } catch (error) {
    const cause = error instanceof Error && error.cause instanceof Error ? error.cause.message : "";
    throw new Error(
      cause === "bad port"
        ? `Browsers refuse the port of ${address}. Serve the page at another, such as 4173.`
        : `Nothing answers at ${address}`,
      { cause: error },
    );
  }
}

export const noneLeft = (port: string) =>
  `No iPhone: Limrun's free minutes are used up for every agent, so another try or a report changes nothing. Look at the page in Chrome at 402 by 874 instead, served with PREVIEW_IPHONE=1 node scripts/preview-page.mjs ${port}, and say in your answer that it was Chrome and not an iPhone.`;

async function start(port: string, isBrowser: boolean, isLight: boolean): Promise<void> {
  if (existsSync(STATE)) {
    throw new Error("There is an iPhone already. Give it back first with: end");
  }
  const address = `http://localhost:${port}/`;
  const build = await pageAt(address);
  if ((await creditsLeft()) === 0) {
    throw new Error(noneLeft(port));
  }
  const made: unknown = JSON.parse(
    lim(
      "create",
      "--json",
      "--model",
      "iphone",
      "--os-version",
      "27",
      "--inactivity-timeout",
      IDLE,
      "--hard-timeout",
      LONGEST,
      "--label",
      "for=cloud-agents",
    ),
  );
  const id = isJsonObject(made) && isJsonObject(made["metadata"]) ? made["metadata"]["id"] : "";
  mkdirSync(".wrangler", { recursive: true });
  writeFileSync(STATE, JSON.stringify({ id, at: Date.now() }));
  lim("simctl", "--", "ui", "booted", "appearance", isLight ? "light" : "dark");
  // The preview has a service to sign in to at the next port.
  const hosts = [`localhost:${port}`, `127.0.0.1:${Number(port) + 1}`];
  lim("tunnel", ...hosts.flatMap((host) => ["--selector", host]), "--detach");
  lim("open-url", address);
  await mustShow("Menu");
  if (!isBrowser) {
    await openFromHomeScreen();
    await mustShow("Menu");
  }
  process.stdout.write(
    `The iPhone shows ${address}${build === undefined ? "" : `, build ${build}`}. It ends by itself after ${IDLE} unused.\n`,
  );
}

/** Limrun counts in credits, of which its iPhones took two a minute when measured on 30 December 2026. */
const CREDITS_A_MINUTE = 2;

export function creditsIn(metrics: string): number | undefined {
  const left = /^limrun_credit_balance (\S+)$/m.exec(metrics)?.[1];
  return left === undefined ? undefined : Number(left);
}

/** What every agent shares, or undefined when Limrun doesn't say. It takes off those of an iPhone once it has ended. */
async function creditsLeft(): Promise<number | undefined> {
  const key = process.env["LIMRUN_API_KEY"] ?? "set-by-cloud-agents";
  try {
    const answer = await fetch("https://api.limrun.com/v1/metrics", {
      headers: { Authorization: `Bearer ${key}` },
    });
    return creditsIn(await answer.text());
  } catch {
    return undefined;
  }
}

async function end(): Promise<void> {
  if (!existsSync(STATE)) {
    process.stdout.write("There is no iPhone to give back.\n");
    return;
  }
  const kept: unknown = JSON.parse(readFileSync(STATE, "utf8"));
  rmSync(STATE);
  if (!isJsonObject(kept)) {
    return;
  }
  try {
    lim("delete", String(kept["id"]));
  } catch (error) {
    process.stdout.write(`It had ended by itself, or could not be ended: ${String(error)}\n`);
  }
  const minutes = Math.ceil((Date.now() - Number(kept["at"])) / 60_000);
  const credits = await creditsLeft();
  const left =
    credits === undefined
      ? "Limrun did not say how many are left."
      : `${Math.floor(credits / CREDITS_A_MINUTE)} are left for all agents.`;
  process.stdout.write(`Given back after ${minutes} min. ${left}\n`);
}

async function main(args: ReadonlyArray<string>): Promise<void> {
  const [command = "help", ...rest] = args;
  switch (command) {
    case "help":
      process.stdout.write(`${HELP}\n`);
      return;
    case "start": {
      const { values, positionals } = parseArgs({
        args: rest,
        allowPositionals: true,
        options: { browser: { type: "boolean" }, light: { type: "boolean" } },
      });
      const [port] = positionals;
      if (port === undefined || !/^\d+$/.test(port)) {
        throw new Error("Say the port of the page, as in: start 4173");
      }
      return start(port, values.browser === true, values.light === true);
    }
    case "drag": {
      const { values, positionals } = parseArgs({
        args: rest,
        allowPositionals: true,
        options: { ms: { type: "string" }, hold: { type: "string" }, rest: { type: "string" } },
      });
      const [fromX, fromY, toX, toY] = positionals.map(Number);
      const places = [
        fromX ?? Number.NaN,
        fromY ?? Number.NaN,
        toX ?? Number.NaN,
        toY ?? Number.NaN,
      ] as const;
      if (!places.every(Number.isFinite)) {
        throw new Error("Say from where to where, as in: drag 200 440 200 720");
      }
      perform(
        drag(places, Number(values.ms ?? 400), Number(values.hold ?? 0), Number(values.rest ?? 0)),
      );
      return;
    }
    case "shot":
      lim("screenshot", ...rest);
      return;
    case "record":
      lim("record", "start", "--quality", "8");
      return;
    case "stop":
      lim("record", "stop", "-o", rest[0] ?? "phone.mp4");
      return;
    case "end":
      return end();
    default:
      process.stdout.write(lim(command, ...rest));
  }
}

if (import.meta.main) {
  try {
    await main(process.argv.slice(2));
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exit(1);
  }
}
