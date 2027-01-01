// An iPhone simulator to try the page on, from Revyl: npm run phone -- help
import { spawn, spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import process from "node:process";
import { setTimeout as sleep } from "node:timers/promises";
import { parseArgs } from "node:util";
import type { JsonObject } from "@earendil-works/pi-durable";
import { isJsonObject, tryParseJsonObject } from "../src/parse.ts";
import { COMPARE_HELP, compare, stepsIn } from "./phone-compare.ts";

const HELP = `npm run phone -- <command>

  start <port>     an iPhone with the page of localhost:<port> open from its Home Screen, without Safari's bars.
                   --browser stays in Safari, --light leaves dark mode off, --device duo or ipad takes an iPhone Duo,
                   folded, or a 13-inch iPad, which stays in Safari, in place of an iPhone 18 Pro
  reopen           closes the page that is on the Home Screen and opens it anew, such as after you served another
                   build at the same port: a before and an after with one iPhone
  tap <x> <y>      hold <x> <y> keeps the finger there for --ms 800
  drag <x> <y> <to x> <to y>   a finger that moves there in --ms 400 and lets go
  type <x> <y> <text>   taps the field there and writes into it, as a keyboard with a cable would: the one on
                   the screen stays away from then on, so tap its keys where it matters
  turn landscape   puts the device on its side; turn portrait puts it back
  fold, unfold     closes an iPhone Duo or opens it
  shot <file.png>  a picture
  record           starts a recording of at most 3 minutes; stop <file.mp4> ends and saves it
  end              gives the iPhone back and says how long it was used and how many minutes are left
  compare          the same steps before and after a change, on GitHub's Macs, without these minutes: compare --help

Places are in points on the screen as it is held, 402 by 874 on an iPhone 18 Pro; a picture has three pixels to a
point, and two on an iPad. A finger can't rest before
it drags, as for reordering, or stay down after it: it can with compare. Anything else goes to \`revyl device\`, such as home, key ENTER, set-appearance light, navigate <address> or --help.`;

const STATE = ".wrangler/phone.json";
const TUNNEL_LOG = ".wrangler/phone-tunnel.log";
// What iOS calls every page on the Home Screen.
const WEB_APP = "com.apple.webapp";
const REVYL = "@revyl/cli@0.3.120";
const API = "https://backend.revyl.ai/api/v1/execution/device-proxy";
// agent-default (not a user rule): 2026-12-31 — how long an iPhone that nobody uses, or that was forgotten, goes on taking minutes.
const IDLE_S = 240;
const LONGEST_S = 45 * 60;
// agent-default (not a user rule): 2026-12-30 — how long the page and iOS may take to show what comes next.
const WAIT_MS = 20_000;
// agent-default (not a user rule): 2026-12-31 — how long the page takes from the Home Screen, of which iOS says nothing; 6 s when tried.
const LOADING_MS = 8000;
// agent-default (not a user rule): 2026-12-30 — how often a tap that iOS ignored is tried.
const PRESSES = 3;

// `add` is where the button is that puts a page on the Home Screen, which iOS doesn't always name.
const MODELS = {
  iphone: { name: "iPhone 18 Pro", system: "iOS 27.0", add: { x: 354, y: 100 } },
  duo: { name: "iPhone Duo", system: "iOS 27.1", add: { x: 334, y: 48 } },
  ipad: { name: "iPad Pro 13-inch (M4)", system: "iOS 27.0", add: undefined },
} as const;
type Model = keyof typeof MODELS;
const isModel = (name: string): name is Model => Object.hasOwn(MODELS, name);

type Phone = { id: string; run: string; at: number; model: Model };
type Label = { label: string; x: number; y: number };

const environment = (phone?: Phone) => ({
  ...process.env,
  // The platform puts the real key, the secret REVYL_API_KEY, in requests to backend.revyl.ai.
  REVYL_API_KEY: process.env["REVYL_API_KEY"] ?? "set-by-cloud-agents",
  REVYL_NO_UPDATE_NOTIFIER: "1",
  npm_config_loglevel: "error",
  // All agents share the key, so a command that names no iPhone could reach another agent's.
  ...(phone !== undefined && { REVYL_SESSION_ID: phone.id }),
});

function revyl(args: ReadonlyArray<string>, phone?: Phone): string {
  const { status, stdout, stderr } = spawnSync("npx", ["--yes", REVYL, ...args], {
    encoding: "utf8",
    env: environment(phone),
    stdio: ["ignore", "pipe", "pipe"],
  });
  if (status !== 0) {
    throw new Error(
      `revyl ${args.slice(0, 2).join(" ")} failed: ${stderr.trim() || stdout.trim()}`,
    );
  }
  return stdout;
}

const device = (phone: Phone, ...args: ReadonlyArray<string>) => revyl(["device", ...args], phone);

function kept(): Phone | undefined {
  const state = existsSync(STATE) ? tryParseJsonObject(readFileSync(STATE, "utf8")) : undefined;
  const { id, run, at, model } = state ?? {};
  return typeof id === "string" &&
    typeof run === "string" &&
    typeof at === "number" &&
    typeof model === "string" &&
    isModel(model)
    ? { id, run, at, model }
    : undefined;
}

function mine(): Phone {
  const phone = kept();
  if (phone === undefined) {
    throw new Error("There is no iPhone, or it ended by itself. Start one with: start <port>");
  }
  utimesSync(STATE, new Date(), new Date());
  return phone;
}

async function ask(phone: Phone, action: string, body?: JsonObject): Promise<string> {
  const answer = await fetch(`${API}/${phone.run}/${action}`, {
    method: body === undefined ? "GET" : "POST",
    headers: {
      authorization: `Bearer ${environment().REVYL_API_KEY}`,
      "content-type": "application/json",
    },
    ...(body !== undefined && { body: JSON.stringify(body) }),
  });
  const text = await answer.text();
  if (!answer.ok) {
    throw new Error(`The iPhone refused the ${action}: ${text}`);
  }
  return text;
}

/** Revyl's own command has no speed for a drag, which its API does. */
async function touch(phone: Phone, action: string, body: JsonObject): Promise<void> {
  await ask(phone, action, body);
}

/** What stands where, from what Revyl tells of the screen. */
export function labelsIn(hierarchy: string): Array<Label> {
  const found: Array<Label> = [];
  const read = (node: unknown) => {
    if (Array.isArray(node)) {
      node.forEach(read);
      return;
    }
    if (!isJsonObject(node)) {
      return;
    }
    const { AXLabel: label, frame, children } = node;
    if (typeof label === "string" && isJsonObject(frame)) {
      const [x, y, width, height] = [frame["x"], frame["y"], frame["width"], frame["height"]];
      if (
        typeof x === "number" &&
        typeof y === "number" &&
        typeof width === "number" &&
        typeof height === "number"
      ) {
        found.push({ label, x: Math.round(x + width / 2), y: Math.round(y + height / 2) });
      }
    }
    read(children);
  };
  const parsed: unknown = JSON.parse(hierarchy);
  read(parsed);
  return found;
}

/** Waits until iOS shows something of these names, the first of them that there is. It names Safari and the Home Screen, not what is in a page. */
async function shown(phone: Phone, names: ReadonlyArray<string>, waitMs = WAIT_MS): Promise<Label> {
  const until = Date.now() + waitMs;
  for (;;) {
    const labels = labelsIn(await ask(phone, "hierarchy"));
    const found = names
      .map((name) => labels.find(({ label }) => label === name))
      .find((label) => label !== undefined);
    if (found !== undefined) {
      return found;
    }
    if (Date.now() > until) {
      throw new Error(
        `The iPhone never showed “${names.join("” or “")}”. See what it shows with: shot now.png`,
      );
    }
    await sleep(300);
  }
}

/** Presses until it leads where it should: iOS ignores a finger while a sheet still slides in. */
async function untilDone(pressing: () => Promise<void>): Promise<void> {
  for (let tries = 1; ; tries += 1) {
    try {
      await pressing();
      return;
    } catch (error) {
      if (tries === PRESSES) {
        throw error;
      }
    }
  }
}

const press = (phone: Phone, name: string, next: string) =>
  untilDone(async () => {
    const { label, x, y } = await shown(phone, [next, name]);
    if (label === next) {
      return;
    }
    await sleep(500);
    await touch(phone, "tap", { x, y });
    await shown(phone, [next], WAIT_MS / 4);
  });

/** For iOS's share sheet, of which it names nothing: has Revyl look for the words in a picture of the screen. */
const pressSeen = (phone: Phone, words: string) =>
  untilDone(async () => {
    await sleep(1000);
    device(phone, "tap", "--target", words);
  });

/** Safari’s button to stop loading turns into “refresh”, or “Reload Page” on an iPad, once the page is there. A fresh Safari now and then never asks for the page. */
async function openInSafari(phone: Phone, address: string): Promise<void> {
  try {
    device(phone, "navigate", address);
    await shown(phone, ["refresh", "Reload Page"], WAIT_MS / 2);
  } catch {
    device(phone, "navigate", address);
    await shown(phone, ["refresh", "Reload Page"]);
  }
}

async function addToHomeScreen(phone: Phone, add: { x: number; y: number }): Promise<void> {
  await press(phone, "Page Menu", "Share");
  await press(phone, "Share", "dismiss popup");
  await pressSeen(phone, "View More");
  await pressSeen(phone, "Add to Home Screen");
  await untilDone(async () => {
    await sleep(2000);
    await touch(phone, "tap", add);
    await shown(phone, ["agents"], WAIT_MS / 4);
  });
}

async function openFromHomeScreen(
  phone: Phone,
  address: string,
  add: { x: number; y: number },
): Promise<void> {
  try {
    await addToHomeScreen(phone, add);
  } catch {
    device(phone, "home");
    await openInSafari(phone, address);
    await addToHomeScreen(phone, add);
  }
  await press(phone, "agents", "Web");
  await sleep(LOADING_MS);
}

/** The page opens as it was kept on the phone and fetches the newest meanwhile, so that shows the second time. */
async function reopen(phone: Phone): Promise<void> {
  for (let opened = 0; opened < 2; opened += 1) {
    await touch(phone, "kill_app", { bundle_id: WEB_APP });
    await touch(phone, "launch", { bundle_id: WEB_APP });
    await sleep(LOADING_MS);
  }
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

export const noneLeft = (port: string, from: string) =>
  `No iPhone: Revyl's free minutes are used up for every agent until ${from}, so another try or a report changes nothing. Use compare, which takes none (compare --help), or look at the page in Chrome at 402 by 874, served with PREVIEW_IPHONE=1 node scripts/preview-page.mjs ${port}, and say in your answer that it was Chrome and not an iPhone.`;

/** What every agent shares, from what `revyl billing status --json` prints. */
export function minutesIn(
  status: string,
): { left: number; from: string; isPaid: boolean } | undefined {
  const plan = tryParseJsonObject(status);
  const free = plan?.["free_minutes"];
  const left = isJsonObject(free) ? free["ios_left"] : undefined;
  const end = plan?.["period_end"];
  return typeof left === "number"
    ? {
        left,
        from: typeof end === "string" ? end.slice(0, 10) : "next month",
        isPaid: plan?.["payg_enrolled"] === true,
      }
    : undefined;
}

const minutes = () => minutesIn(revyl(["billing", "status", "--json"]));

async function start(
  port: string,
  model: Model,
  isBrowser: boolean,
  isLight: boolean,
): Promise<void> {
  if (kept() !== undefined) {
    throw new Error("There is an iPhone already. Give it back first with: end");
  }
  const address = `http://localhost:${port}/`;
  const build = await pageAt(address);
  const shared = minutes();
  if (shared?.left === 0 && !shared.isPaid) {
    throw new Error(noneLeft(port, shared.from));
  }
  process.stdout.write("Revyl lends two iPhones at once; with both in use, this waits for one.\n");
  const { name, system, add } = MODELS[model];
  const made = tryParseJsonObject(
    revyl([
      "device",
      "start",
      "--json",
      "--no-open",
      "--fast",
      "--platform",
      "ios",
      "--device-model",
      name,
      "--os-version",
      system,
      "--appearance",
      isLight ? "light" : "dark",
      "--timeout",
      String(IDLE_S),
    ]),
  );
  const { session_id: id, workflow_run_id: run } = made ?? {};
  if (typeof id !== "string" || typeof run !== "string") {
    throw new Error(`Revyl did not say which iPhone it started: ${JSON.stringify(made)}`);
  }
  const phone = { id, run, at: Date.now(), model };
  mkdirSync(".wrangler", { recursive: true });
  writeFileSync(STATE, JSON.stringify(phone));
  const log = openSync(TUNNEL_LOG, "w");
  // The preview has a service to sign in to at the next port.
  const hosts = [`localhost:${port}`, `127.0.0.1:${Number(port) + 1}`];
  spawn(process.execPath, [import.meta.filename, "keep", ...hosts], {
    detached: true,
    stdio: ["ignore", log, log],
  }).unref();
  const until = Date.now() + WAIT_MS;
  while (!readFileSync(TUNNEL_LOG, "utf8").includes('"status":"active"')) {
    if (Date.now() > until) {
      throw new Error(`The iPhone cannot reach the page: ${readFileSync(TUNNEL_LOG, "utf8")}`);
    }
    await sleep(200);
  }
  await openInSafari(phone, address);
  if (!isBrowser && add !== undefined) {
    await openFromHomeScreen(phone, address, add);
  }
  process.stdout.write(
    `The iPhone opened ${address}${build === undefined ? "" : `, build ${build}`}. It ends by itself after ${IDLE_S / 60} minutes unused.\n`,
  );
}

/** Runs beside the iPhone: links it to this machine, and gives it back once unused. Revyl itself takes the link for use. */
async function keep(hosts: ReadonlyArray<string>): Promise<void> {
  const phone = mine();
  const tunnel = spawn("npx", ["--yes", REVYL, "device", "tunnel", "--json", ...hosts], {
    env: environment(phone),
    detached: true,
    stdio: "inherit",
  });
  while (kept()?.id === phone.id) {
    const unused = Date.now() - statSync(STATE).mtimeMs;
    if (unused > IDLE_S * 1000 || Date.now() - phone.at > LONGEST_S * 1000) {
      rmSync(STATE);
      device(phone, "stop");
    } else {
      await sleep(2000);
    }
  }
  if (tunnel.pid !== undefined && tunnel.exitCode === null) {
    process.kill(-tunnel.pid);
  }
}

function end(): void {
  const phone = kept();
  rmSync(STATE, { force: true });
  if (phone === undefined) {
    process.stdout.write("There is no iPhone to give back, or it ended by itself.\n");
    return;
  }
  device(phone, "stop");
  const used = Math.ceil((Date.now() - phone.at) / 60_000);
  const shared = minutes();
  const left =
    shared === undefined
      ? "Revyl did not say how many are left."
      : `${shared.left} are left for all agents until ${shared.from}.`;
  process.stdout.write(`Given back after ${used} min. ${left}\n`);
}

/** Saves what was recorded without the black that Revyl puts on both sides, where there is an ffmpeg to cut it off. */
function saveRecording(phone: Phone, file: string): void {
  device(phone, "record", "stop", "--output", file);
  if (phone.model !== "iphone") {
    return;
  }
  const cut = `${file}.cut.mp4`;
  const { status } = spawnSync(
    "ffmpeg",
    ["-y", "-v", "error", "-i", file, "-vf", "crop=2*floor(ih*402/874/2):ih", cut],
    { stdio: "ignore" },
  );
  if (status === 0) {
    renameSync(cut, file);
  } else {
    rmSync(cut, { force: true });
  }
}

function numbers(given: ReadonlyArray<string>, count: number, example: string): Array<number> {
  const places = given.map(Number);
  if (places.length !== count || !places.every(Number.isFinite)) {
    throw new Error(`Say where, as in: ${example}`);
  }
  return places;
}

async function main(args: ReadonlyArray<string>): Promise<void> {
  const [command = "help", ...rest] = args;
  const timed = () => {
    const { values, positionals } = parseArgs({
      args: rest,
      allowPositionals: true,
      options: { ms: { type: "string" } },
    });
    return { ms: values.ms === undefined ? undefined : Number(values.ms), positionals };
  };
  switch (command) {
    case "help":
      process.stdout.write(`${HELP}\n`);
      return;
    case "start": {
      const { values, positionals } = parseArgs({
        args: rest,
        allowPositionals: true,
        options: {
          browser: { type: "boolean" },
          light: { type: "boolean" },
          device: { type: "string", default: "iphone" },
        },
      });
      const [port] = positionals;
      if (port === undefined || !/^\d+$/.test(port)) {
        throw new Error("Say the port of the page, as in: start 4173");
      }
      if (!isModel(values.device)) {
        throw new Error(`Say which device: ${Object.keys(MODELS).join(", ")}`);
      }
      return start(port, values.device, values.browser === true, values.light === true);
    }
    case "compare": {
      const { values, positionals } = parseArgs({
        args: rest,
        allowPositionals: true,
        options: {
          help: { type: "boolean" },
          light: { type: "boolean" },
          preview: { type: "string" },
        },
      });
      const [file, before, after = "HEAD"] = positionals;
      if (values.help === true || file === undefined || before === undefined) {
        process.stdout.write(`${COMPARE_HELP}\n`);
        return;
      }
      const { preview = "", light: isLight = false } = values;
      const steps = stepsIn(readFileSync(file, "utf8"));
      process.stdout.write(`${compare(steps, { before, after, preview, isLight })}\n`);
      return;
    }
    case "keep":
      return keep(rest);
    case "reopen":
      return reopen(mine());
    case "tap": {
      const [x = 0, y = 0] = numbers(rest, 2, "tap 32 92");
      return touch(mine(), "tap", { x, y });
    }
    case "hold": {
      const { ms = 800, positionals } = timed();
      const [x = 0, y = 0] = numbers(positionals, 2, "hold 200 200");
      return touch(mine(), "longpress", { x, y, duration_ms: ms });
    }
    case "drag": {
      const { ms = 400, positionals } = timed();
      const [fromX = 0, fromY = 0, toX = 0, toY = 0] = numbers(
        positionals,
        4,
        "drag 200 440 200 720",
      );
      return touch(mine(), "drag", {
        start_x: fromX,
        start_y: fromY,
        end_x: toX,
        end_y: toY,
        duration_ms: ms,
      });
    }
    case "type": {
      const [x = 0, y = 0] = numbers(rest.slice(0, 2), 2, 'type 180 416 "hello"');
      return touch(mine(), "input", { x, y, text: rest.slice(2).join(" "), clear_first: false });
    }
    case "turn":
      process.stdout.write(device(mine(), "set-orientation", rest[0] ?? "landscape"));
      return;
    case "fold":
    case "unfold":
      process.stdout.write(device(mine(), "set-fold-state", `${command}ed`));
      return;
    case "shot":
      device(mine(), "screenshot", "--out", rest[0] ?? "phone.png");
      return;
    case "record":
      device(mine(), "record", "start");
      return;
    case "stop":
      saveRecording(mine(), rest[0] ?? "phone.mp4");
      return;
    case "end":
      end();
      return;
    default:
      process.stdout.write(device(mine(), command, ...rest));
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
