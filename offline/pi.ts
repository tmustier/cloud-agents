import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isJsonObject, parseJsonObject } from "../src/parse.ts";
import { startOffline } from "./start.ts";

const ROOT = join(import.meta.dirname, "..");
const PLUGIN = join(ROOT, "clients/pi-roam");
const INSTALLED = join(PLUGIN, "node_modules");
const PI_ROAM = "@earendil-works/pi-roam";
// agent-default (not a user rule): 2026-12-26 — the offline Worker's own port.
const WORKER_PORT = 8788;

/**
 * Where the Pi and its files are. Outside the repository: Pi Roam refuses a plugin whose folder holds Pi Roam's own
 * plugins, as `clients/pi-roam/node_modules` does, and its page stays empty when run from the repository's root, whose
 * packages hold two versions of React.
 */
const dir = process.env["PI_DIR"] ?? join(tmpdir(), "cloud-agents-pi");
const roam = join(dir, "roam");
const home = join(dir, "home");
const data = join(dir, "pi");

const versionIn = (modules: string): string | undefined => {
  const manifest = join(modules, PI_ROAM, "package.json");
  if (!existsSync(manifest)) {
    return undefined;
  }
  const version = parseJsonObject(readFileSync(manifest, "utf8"))["version"];
  return typeof version === "string" ? version : undefined;
};

function copyPiRoam(): void {
  const wanted = versionIn(INSTALLED);
  if (wanted === undefined) {
    throw new Error(
      "Install the plugin's packages first: (cd clients/pi-roam && npm ci --ignore-scripts)",
    );
  }
  if (versionIn(join(roam, "node_modules")) === wanted) {
    return;
  }
  rmSync(roam, { recursive: true, force: true });
  mkdirSync(roam, { recursive: true });
  cpSync(INSTALLED, join(roam, "node_modules"), { recursive: true, verbatimSymlinks: true });
}

/** Runs `pi-roam` on this Pi, as a person whose home is the Pi's own folder. */
function piRoam(...args: Array<string>): string {
  return execFileSync(join(roam, "node_modules/.bin/pi-roam"), [...args, "--dir", data], {
    env: { ...process.env, HOME: home },
    encoding: "utf8",
  });
}

function hasPlugin(): boolean {
  const listed = parseJsonObject(piRoam("plugin", "list", "--json"))["plugins"];
  return (
    Array.isArray(listed) &&
    listed.some((row) => isJsonObject(row) && row["name"] === "tmustier.cloud")
  );
}

function isTaken(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = connect({ port, host: "localhost" });
    const settle = (taken: boolean) => {
      socket.destroy();
      resolve(taken);
    };
    socket.once("connect", () => settle(true));
    socket.once("error", () => settle(false));
  });
}

copyPiRoam();
const hasWorker = await isTaken(WORKER_PORT);
const worker = hasWorker
  ? { url: `http://localhost:${WORKER_PORT}`, token: "offline", stop: async () => {} }
  : await startOffline({ port: WORKER_PORT, state: ".cloudflare/offline", watches: true });

mkdirSync(join(home, ".config/cloud-agents"), { recursive: true });
writeFileSync(
  join(home, ".config/cloud-agents/config.json"),
  JSON.stringify({ url: worker.url, token: worker.token }),
);
const started = piRoam().trim();
if (hasPlugin()) {
  piRoam("apply");
} else {
  piRoam("plugin", "install", PLUGIN, "--yes");
}

const stopPi = `HOME=${home} ${join(roam, "node_modules/.bin/pi-roam")} stop --dir ${data}`;
console.log(`
${started}

The first time, in that page:
  1. Settings (the cog) > Cloud agents > "Use the cloud-agents CLI's sign-in". It then says "Configured for ${worker.url}".
  2. Home (the Pi mark) > Anthropic > Anthropic API key > any text. Pi only lists that provider's models; the Worker's
     stand-in model answers.
Then a session started with "Where it runs" on Cloud runs in the Worker here, and every agent there shows in Pi's list.

The Worker:  ${worker.url}   (CLOUD_AGENTS_URL=${worker.url} CLOUD_AGENTS_TOKEN=${worker.token} node cli/cloud-agents.ts ls)
After changing the plugin, run this again, from another terminal: it loads the change into the Pi and ends.
${hasWorker ? `The Worker ran already, so this ends now and the Pi stays. To stop the Pi: ${stopPi}` : "Ctrl-C stops the Worker and the Pi."}
`);

if (!hasWorker) {
  const end = async () => {
    try {
      piRoam("stop");
    } finally {
      await worker.stop();
    }
    process.exit(0);
  };
  process.on("SIGINT", () => void end());
  process.on("SIGTERM", () => void end());
}
