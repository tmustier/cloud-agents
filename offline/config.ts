import type { CloudflareConfig, PluginConfig } from "@cloudflare/vite-plugin";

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
