import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { isJsonObject } from "../src/parse.ts";
import type { StartRunnerOptions } from "./runner.ts";

type Asked = {
  id: string;
  token?: string | undefined;
  cwd?: string | undefined;
  shareNetwork: boolean;
};

/** What `runner start` was asked for, with the rest from the environment and what `runners add --save` kept. */
export function runnerOptions(
  configDir: string,
  { id, token, cwd, shareNetwork }: Asked,
  configuredUrl?: () => string,
): StartRunnerOptions {
  const path = join(configDir, "runners", `${id}.json`);
  const parsed: unknown = existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : {};
  const saved = isJsonObject(parsed) ? parsed : {};
  const savedUrl = typeof saved["url"] === "string" ? saved["url"] : undefined;
  let workerUrl = process.env["CLOUD_AGENTS_URL"] || savedUrl;
  let secret = token ?? process.env["CLOUD_AGENTS_RUNNER_TOKEN"];
  if (!secret && typeof saved["token"] === "string" && savedUrl !== undefined) {
    if (workerUrl && new URL(workerUrl).origin !== new URL(savedUrl).origin) {
      throw new Error(
        "The saved runner token is for a different Worker. Pass --token or unset CLOUD_AGENTS_URL.",
      );
    }
    secret = saved["token"];
  }
  workerUrl ||= configuredUrl?.();
  if (!secret || !workerUrl) {
    throw new Error(
      `No runner token found for "${id}". Pass --token or run \`cloud-agents runners add ${id} --save\`.`,
    );
  }
  const savedCwd = typeof saved["cwd"] === "string" ? saved["cwd"] : undefined;
  return {
    runnerId: id,
    shareNetwork,
    token: secret,
    workerUrl,
    cwd: cwd || savedCwd || process.cwd(),
  };
}
