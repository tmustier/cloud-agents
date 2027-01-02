import { execFile, spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { createHash } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, resolve, basename } from "node:path";
import { parseEnv, promisify } from "node:util";
import { Miniflare, MiniflareWorkerConfigSchema } from "miniflare";
import type { JsonObject } from "@earendil-works/pi-durable";
import { isJsonObject, parseJsonObject } from "../src/parse.ts";

const ROOT = join(import.meta.dirname, "..");
const LINKED = ["src", "web", "offline", "scripts", "node_modules"].concat([
  "cloudflare.config.ts",
  "vite.config.ts",
  "package.json",
  "tsconfig.json",
]);
const WORKER = ".cloudflare/output/v1/workers/default";
const CACHE_ROOT = join(ROOT, ".wrangler", "offline-build");
const CACHE_INPUTS = [
  "src",
  "web",
  "offline",
  "scripts",
  "clients",
  "patches",
  "cloudflare.config.ts",
  "vite.config.ts",
  "package.json",
  "package-lock.json",
  "tsconfig.json",
  "index.html",
];
const CACHE_ENV = [
  "WORKER_REVISION",
  "WORKER_ORIGIN",
  "CLOUD_AGENTS_FEATURES",
  "CLOUD_AGENTS_HABITS",
];
// agent-default (not a user rule): 2027-01-01 — keep a few recent offline builds cached and avoid pruning anything a concurrent test run may still use.
const MAX_CACHED_BUILDS = 4;
const MIN_PRUNE_AGE_MS = 30 * 60_000;

function isErrno(error: unknown, code: string): boolean {
  return error instanceof Error && "code" in error && error.code === code;
}

function touch(path: string): void {
  const now = new Date();
  try {
    utimesSync(path, now, now);
  } catch (error) {
    if (!isErrno(error, "ENOENT")) {
      throw error;
    }
  }
}

function offlineFingerprint(): string | undefined {
  const head = spawnSync("git", ["rev-parse", "HEAD"], { cwd: ROOT, encoding: "utf8" });
  const commit = head.stdout.trim();
  if (head.status !== 0 || commit === "") {
    return undefined;
  }
  const status = spawnSync(
    "git",
    ["status", "--porcelain=v1", "-z", "--untracked-files=all", "--", ...CACHE_INPUTS],
    { cwd: ROOT, encoding: "utf8" },
  );
  if (status.status !== 0) {
    return undefined;
  }
  const hash = createHash("sha256");
  hash.update(`offline-build-v1\0${process.version}\0${commit}\0`);
  for (const name of CACHE_ENV) {
    const value = process.env[name] ?? "";
    hash.update(`${name}=${value}\0`);
    if ((name === "CLOUD_AGENTS_FEATURES" || name === "CLOUD_AGENTS_HABITS") && value !== "") {
      try {
        hash.update(readFileSync(resolve(ROOT, value)));
        hash.update("\0");
      } catch {
        return undefined;
      }
    }
  }
  try {
    const lock = lstatSync(join(ROOT, "node_modules", ".package-lock.json"));
    hash.update(`nm:${lock.mtimeMs}:${lock.size}\0`);
  } catch (error) {
    if (!isErrno(error, "ENOENT")) {
      return undefined;
    }
    hash.update("nm:missing\0");
  }
  const entries = status.stdout.split("\0");
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i];
    if (!entry) {
      continue;
    }
    const xy = entry.slice(0, 2);
    const path = entry.slice(3);
    hash.update(`${xy}\0${path}\0`);
    if (xy[0] === "R" || xy[0] === "C" || xy[1] === "R" || xy[1] === "C") {
      i += 1;
      hash.update(`${entries[i] ?? ""}\0`);
    }
    const full = join(ROOT, path);
    try {
      const stat = lstatSync(full);
      if (stat.isSymbolicLink()) {
        hash.update(`symlink\0${readlinkSync(full)}\0`);
      } else if (stat.isFile()) {
        hash.update("file\0");
        hash.update(readFileSync(full));
        hash.update("\0");
      } else {
        return undefined;
      }
    } catch (error) {
      if (!isErrno(error, "ENOENT")) {
        return undefined;
      }
      hash.update("missing\0");
    }
  }
  return hash.digest("hex").slice(0, 24);
}

function pruneCache(keep: string): void {
  let entries;
  try {
    entries = readdirSync(CACHE_ROOT, { withFileTypes: true });
  } catch (error) {
    if (isErrno(error, "ENOENT")) {
      return;
    }
    throw error;
  }
  const now = Date.now();
  const cached: Array<{ name: string; mtimeMs: number }> = [];
  for (const entry of entries) {
    if (!entry.isDirectory() || entry.name === keep) {
      continue;
    }
    const path = join(CACHE_ROOT, entry.name);
    let mtimeMs: number;
    try {
      mtimeMs = statSync(path).mtimeMs;
    } catch (error) {
      if (isErrno(error, "ENOENT")) {
        continue;
      }
      throw error;
    }
    if (entry.name.startsWith(".tmp-")) {
      if (now - mtimeMs >= MIN_PRUNE_AGE_MS) {
        rmSync(path, { recursive: true, force: true });
      }
    } else {
      cached.push({ name: entry.name, mtimeMs });
    }
  }
  cached.sort((a, b) => b.mtimeMs - a.mtimeMs);
  for (const stale of cached.slice(MAX_CACHED_BUILDS - 1)) {
    if (now - stale.mtimeMs >= MIN_PRUNE_AGE_MS) {
      rmSync(join(CACHE_ROOT, stale.name), { recursive: true, force: true });
    }
  }
}

async function buildInto(folder: string): Promise<void> {
  for (const name of LINKED) {
    symlinkSync(join(ROOT, name), join(folder, name));
  }
  // The build names the page's file after where it really is.
  copyFileSync(join(ROOT, "index.html"), join(folder, "index.html"));
  await promisify(execFile)("node_modules/.bin/vp", ["build", "--mode", "offline"], {
    cwd: folder,
    env: { ...process.env, VITEST: "", CLOUD_AGENTS_OFFLINE: "1", CLOUD_AGENTS_OWNER: "offline" },
  });
}

/**
 * Builds the offline Worker and its page once, for any number of servers, and gives the folder. That is kept outside
 * `.cloudflare/output` here, as deploys read that folder and must never find a Worker that signs anyone in.
 */
export async function buildOffline(): Promise<string> {
  const key = offlineFingerprint();
  if (key === undefined) {
    const folder = mkdtempSync(join(tmpdir(), "offline-build-"));
    process.once("exit", () => rmSync(folder, { recursive: true, force: true }));
    await buildInto(folder);
    return folder;
  }
  const target = join(CACHE_ROOT, key);
  const config = join(target, WORKER, "worker.config.json");
  if (existsSync(config)) {
    touch(target);
    return target;
  }
  mkdirSync(CACHE_ROOT, { recursive: true });
  const staging = mkdtempSync(join(CACHE_ROOT, `.tmp-${key}-`));
  const cleanupStaging = () => rmSync(staging, { recursive: true, force: true });
  process.once("exit", cleanupStaging);
  try {
    await buildInto(staging);
    try {
      renameSync(staging, target);
    } catch (error) {
      cleanupStaging();
      if (!existsSync(config)) {
        throw error;
      }
    }
  } catch (error) {
    cleanupStaging();
    throw error;
  } finally {
    process.off("exit", cleanupStaging);
  }
  touch(target);
  pruneCache(key);
  return target;
}

/** Serves a build of `buildOffline` with data of its own. */
export async function serveBuilt(of: {
  build: string;
  port: number;
  state: string;
  origin?: string;
}): Promise<() => Promise<void>> {
  const worker = join(of.build, WORKER);
  const {
    manifest: _,
    assets,
    env,
    ...config
  } = parseJsonObject(readFileSync(join(worker, "worker.config.json"), "utf8"));
  const secrets = parseEnv(readFileSync(join(ROOT, ".dev.vars.offline"), "utf8"));
  if (!isJsonObject(assets) || !isJsonObject(env)) {
    throw new Error("The build wrote no Worker with a page");
  }
  const bindings: JsonObject = { ...env };
  for (const [name, value] of Object.entries(secrets)) {
    bindings[name] = { type: "text", value: value ?? "" };
  }
  if (of.origin !== undefined) {
    bindings["WORKER_ORIGIN"] = { type: "text", value: of.origin };
  }
  const parsed = MiniflareWorkerConfigSchema.parse({
    ...config,
    env: bindings,
    assets: { ...assets, directory: join(worker, "assets"), hasUserWorker: true },
    manifest: {
      mainModule: "index.js",
      modulesRoot: join(worker, "bundle"),
      modules: modulesIn(join(worker, "bundle")),
    },
  });
  if (process.env["OFFLINE_HOST"] === "node") {
    return serveOnNode({ worker, state: of.state, port: of.port, env: { ...secrets, WORKER_ORIGIN: of.origin ?? "" } });
  }
  const server = new Miniflare({
    port: of.port,
    resourcePersistencePath: of.state,
    telemetry: { enabled: false },
    workers: [{ config: parsed }],
  });
  await server.ready;
  return () => server.dispose();
}

/** The same build on plain Node (`hosts/node`). */
async function serveOnNode(of: {
  worker: string;
  state: string;
  port: number;
  env: Record<string, string | undefined>;
}): Promise<() => Promise<void>> {
  const servers = process.env["OFFLINE_SERVERS"];
  const args = [join(ROOT, servers ? "hosts/node/many.ts" : "hosts/node/start.ts"), of.worker, of.state, String(of.port), ...(servers ? [servers] : [])];
  const child = spawn(process.execPath, args, {
    env: { ...process.env, NODE_OPTIONS: "", HOST_ONE_OUTSIDE: "1", STATE_PREFIX: `${basename(of.state)}-${createHash("sha256").update(of.state).digest("hex").slice(0, 12)}/`, ...of.env },
    stdio: ["ignore", "inherit", "inherit"],
  });
  const kill = () => child.kill("SIGKILL");
  process.once("exit", kill);
  const ended = once(child, "exit");
  return async () => {
    kill();
    await ended;
    process.off("exit", kill);
  };
}

function modulesIn(folder: string) {
  const files = readdirSync(folder, { recursive: true, withFileTypes: true }).filter(
    (entry) => entry.isFile() && !entry.name.endsWith(".map"),
  );
  return Object.fromEntries(
    files.map((entry) => {
      const path = join(entry.parentPath, entry.name);
      const isWasm = entry.name.endsWith(".wasm");
      const contents = readFileSync(path);
      return [
        relative(folder, path),
        isWasm
          ? { type: "wasm", contents: new Uint8Array(contents) }
          : { type: "esm", contents: contents.toString("utf8") },
      ];
    }),
  );
}
