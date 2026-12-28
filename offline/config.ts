import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, normalize } from "node:path";
import type { CloudflareConfig, PluginConfig } from "@cloudflare/vite-plugin";
import type { Plugin } from "vite-plus";

type WorkerExports = NonNullable<NonNullable<CloudflareConfig["worker"]>["exports"]>;

/** `cf dev --mode offline`: without containers, with stand-ins for what is outside the Worker, and data of its own. */
export function pluginOptions({ command, mode }: { command: string; mode: string }): PluginConfig {
  if (mode !== "offline") {
    return {};
  }
  if (command !== "serve") {
    throw new Error("Offline mode is only for development: it can't be built or deployed");
  }
  return {
    config: withoutContainers,
    persistState: { path: process.env["OFFLINE_STATE"] || ".cloudflare/offline" },
  };
}

function withoutContainers(config: CloudflareConfig): CloudflareConfig {
  const { worker } = config;
  const { AI: _ai, ...env } = worker?.env ?? {};
  const exports: WorkerExports = {};
  for (const [name, value] of Object.entries(worker?.exports ?? {})) {
    if ("container" in value) {
      const { container: _, ...rest } = value;
      exports[name] = rest;
    } else {
      exports[name] = value;
    }
  }
  return {
    ...config,
    containers: [],
    worker: { ...worker, env, entrypoint: "offline/worker.ts", exports },
  };
}

// agent-default (not a user rule): 2026-12-28 — the "minute" a schedule waits here.
const MINUTE_MS = 2000;
const TYPES = new Map([
  ["js", "text/javascript"],
  ["css", "text/css"],
  ["woff2", "font/woff2"],
  ["svg", "image/svg+xml"],
  ["png", "image/png"],
]);

/** Schedules wait seconds for minutes, so that a test sees one come due. */
export function shortMinutes(): Plugin {
  return {
    name: "short-minutes",
    enforce: "pre",
    apply: (_config, { mode }) => mode === "offline",
    transform(code, id) {
      if (!id.endsWith("/src/schedule.ts")) {
        return null;
      }
      const shorter = code.replace(/const MINUTE_MS = 60_?000/, `const MINUTE_MS = ${MINUTE_MS}`);
      if (shorter === code) {
        throw new Error("src/schedule.ts no longer says how long a minute is");
      }
      return shorter;
    },
  };
}

/** Serves the page as it is released, in one load of a few files rather than of every module. */
export function builtPage(): Plugin {
  let folder = "";
  return {
    name: "built-page",
    apply: (_config, { mode }) => mode === "offline" && process.env["OFFLINE_PAGE"] === "built",
    configureServer(server) {
      folder = mkdtempSync(join(tmpdir(), "offline-page-"));
      const env = { ...process.env, VITEST: "1", OFFLINE_PAGE: "" };
      execFileSync("npx", ["vp", "build", "--outDir", folder, "--emptyOutDir"], {
        cwd: join(import.meta.dirname, ".."),
        env,
        stdio: "ignore",
      });
      server.httpServer?.once("close", () => rmSync(folder, { recursive: true, force: true }));
      server.middlewares.use((request, response, next) => {
        const path = normalize((request.url ?? "").split("?")[0] ?? "");
        if (!path.startsWith("/assets/")) {
          next();
          return;
        }
        response.setHeader(
          "content-type",
          TYPES.get(path.split(".").at(-1) ?? "") ?? "application/octet-stream",
        );
        response.setHeader("cache-control", "max-age=31536000, immutable");
        response.end(readFileSync(join(folder, path)));
      });
    },
    transformIndexHtml: {
      order: "post",
      handler: () => readFileSync(join(folder, "index.html"), "utf8"),
    },
  };
}
