import type { RunnerRecord } from "../src/runner-protocol.ts";
import type { SandboxProvider, SandboxProviderSettings } from "../src/sandbox-provider.ts";
import { providerIn } from "./model-families.ts";

export type MachineChoice = SandboxProvider | `runner:${string}`;

export const isRunnerChoice = (value: MachineChoice | undefined): value is `runner:${string}` =>
  value?.startsWith("runner:") === true;

export const runnerIdOf = (value: `runner:${string}`): string => value.slice("runner:".length);

/** Active (unrevoked) runners, online ones first and then by name. */
export function activeRunners(runners: ReadonlyArray<RunnerRecord>): Array<RunnerRecord> {
  return runners
    .filter((runner) => runner.revokedAt === undefined)
    .toSorted((a, b) => {
      if (a.online !== b.online) {
        return a.online ? -1 : 1;
      }
      return (a.name || a.id).localeCompare(b.name || b.id);
    });
}

export function sandboxChoice(
  settings: SandboxProviderSettings | undefined,
  picked: MachineChoice | undefined,
  profile: string | undefined,
  model: string | undefined,
  hasRepo = false,
  now = Date.now(),
) {
  const isAntigravity = providerIn(model ?? "") === "antigravity";
  const requires =
    profile !== undefined ? "Chrome profiles" : isAntigravity ? "Antigravity models" : undefined;
  const unavailable = {
    e2b:
      requires !== undefined
        ? `${requires} need Cloudflare.`
        : settings?.hasKey === false
          ? "Add an E2B API key in Settings → Platform keys."
          : undefined,
    sailbox:
      requires !== undefined
        ? `${requires} need Cloudflare.`
        : settings !== undefined && settings.hasSailboxKey !== true
          ? "Add a Sailbox API key in Settings → Platform keys."
          : undefined,
  };
  const provider = settings?.provider;
  const automatic =
    settings?.trialUntil !== undefined && settings.trialUntil > now
      ? settings.hasKey && settings.hasSailboxKey && requires === undefined
        ? ("random" as const)
        : "cloudflare"
      : provider !== undefined && provider !== "cloudflare" && unavailable[provider] !== undefined
        ? "cloudflare"
        : provider;
  const reason = picked === "e2b" || picked === "sailbox" ? unavailable[picked] : undefined;
  const conflict =
    reason !== undefined
      ? `${reason} Choose another sandbox.`
      : isRunnerChoice(picked)
        ? isAntigravity
          ? "Antigravity models need a Cloudflare sandbox. Choose another model or a sandbox."
          : hasRepo
            ? "Runners can’t start in a repository. Choose No project or a sandbox."
            : undefined
        : undefined;
  return { automatic, unavailable, conflict };
}
