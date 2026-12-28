import { join } from "node:path";
import type { CloudflareConfig, PluginConfig } from "@cloudflare/vite-plugin";
import type { Plugin } from "vite-plus";

type WorkerExports = NonNullable<NonNullable<CloudflareConfig["worker"]>["exports"]>;

/** `cf dev --mode offline`, and the build in a temporary folder that the tests serve: without containers, with stand-ins for what is outside the Worker, and data of its own. */
export function pluginOptions({ command, mode }: { command: string; mode: string }): PluginConfig {
  if (mode !== "offline") {
    return {};
  }
  if (command !== "serve" && process.cwd() === join(import.meta.dirname, "..")) {
    throw new Error("Offline mode is only for development: it can't be built or deployed");
  }
  return {
    config: withoutContainers,
    // Servers that start side by side would all find the same port free.
    inspectorPort: false,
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
/** Schedules of a build for the tests wait seconds for minutes, so that a test sees one come due. */
export function shortMinutes(): Plugin {
  return {
    name: "short-minutes",
    enforce: "pre",
    apply: (_config, { command, mode }) => command === "build" && mode === "offline",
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
