import { join } from "node:path";
import { bindings } from "cf/config";
import type { CloudflareConfig, PluginConfig } from "@cloudflare/vite-plugin";
import type { Plugin } from "vite-plus";

type WorkerExports = NonNullable<NonNullable<CloudflareConfig["worker"]>["exports"]>;

/** `vp dev --mode offline`, and the build in a temporary folder that the tests serve: without containers, with stand-ins for what is outside the Worker, and data of its own. */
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
  const { AI: _ai, IMAGES: _images, MEDIA: _media, VISITS: _visits, ...env } = worker?.env ?? {};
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
    accountId: undefined,
    containers: [],
    worker: {
      ...worker,
      domains: [],
      triggers: [],
      placement: undefined,
      env: {
        ...env,
        OWNER: bindings.text("offline"),
        ACCOUNT_ID: bindings.text(""),
        DOMAIN: bindings.text(""),
        PORTAL_DOMAIN: bindings.text(""),
        CLOUD_AGENTS_DOMAIN: bindings.text(""),
        ACCESS_TEAM_DOMAIN: bindings.text(""),
        ACCESS_AUD: bindings.text(""),
        ACCESS_EMAILS: bindings.text(""),
        PROJECT_IMAGES: bindings.text("off"),
        SHARED_INSTRUCTIONS_URL: bindings.text(""),
        VISITS_D1_ID: bindings.text(""),
        SERVICE_REPO: bindings.text("offline/cloud-agents"),
        MAP_TILE_LIGHT_URL: bindings.text("https://tiles.example.test/light/{z}/{x}/{y}.png"),
        MAP_TILE_DARK_URL: bindings.text("https://tiles.example.test/dark/{z}/{x}/{y}.png"),
      },
      entrypoint: "offline/worker.ts",
      exports,
    },
  };
}

// agent-default (not a user rule): 2026-12-28 — how long what waits half a minute or a minute waits here.
const MINUTE_MS = 2000;
const MINUTES = [
  { file: "/src/schedule.ts", minute: /(const MINUTE_MS = )60_000/ },
  { file: "/src/slack-card-store.ts", minute: /(const RETRY_MS = )60_000/ },
  { file: "/src/outcome.ts", minute: /(const TELL_AGAIN_MS = \{ first: )60_000/ },
  { file: "/src/runner.ts", minute: /(const FAILED_RECHECK_MS = )30_000/ },
];

/** A build for the tests waits seconds for a minute, so that a test sees a schedule come due or an alert go out again. */
export function shortMinutes(): Plugin {
  return {
    name: "short-minutes",
    enforce: "pre",
    apply: (_config, { command, mode }) => command === "build" && mode === "offline",
    transform(code, id) {
      const waits = MINUTES.find(({ file }) => id.endsWith(file));
      if (waits === undefined) {
        return null;
      }
      const shorter = code.replace(waits.minute, `$1${MINUTE_MS}`);
      if (shorter === code) {
        throw new Error(`${waits.file} no longer says how long a minute is`);
      }
      return shorter;
    },
  };
}
