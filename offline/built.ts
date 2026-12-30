import { execFile } from "node:child_process";
import { copyFileSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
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

/**
 * Builds the offline Worker and its page once, for any number of servers, and gives the folder. That is a temporary one
 * with links to the source, as deploys read `.cloudflare/output` here and must never find a Worker that signs anyone in.
 */
export async function buildOffline(): Promise<string> {
  const folder = mkdtempSync(join(tmpdir(), "offline-build-"));
  process.once("exit", () => rmSync(folder, { recursive: true, force: true }));
  for (const name of LINKED) {
    symlinkSync(join(ROOT, name), join(folder, name));
  }
  // The build names the page's file after where it really is.
  copyFileSync(join(ROOT, "index.html"), join(folder, "index.html"));
  await promisify(execFile)("node_modules/.bin/vp", ["build", "--mode", "offline"], {
    cwd: folder,
    env: { ...process.env, VITEST: "", CLOUD_AGENTS_OFFLINE: "1", CLOUD_AGENTS_OWNER: "offline" },
  });
  return folder;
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
  const server = new Miniflare({
    port: of.port,
    resourcePersistencePath: of.state,
    telemetry: { enabled: false },
    workers: [{ config: parsed }],
  });
  await server.ready;
  return () => server.dispose();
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
