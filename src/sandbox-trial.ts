import type { SandboxProvider, SandboxProviderSettings } from "./sandbox-provider";
import { isJsonObject } from "./parse";

export function trialRequest(args: unknown): { until?: number | null } | undefined {
  if (!isJsonObject(args) || Object.keys(args).some((key) => key !== "until")) {
    return undefined;
  }
  const value = args["until"];
  if (value === undefined) {
    return {};
  }
  if (value === null) {
    return { until: null };
  }
  if (typeof value !== "string") {
    return undefined;
  }
  try {
    return { until: Temporal.Instant.from(value).epochMilliseconds };
  } catch {
    return undefined;
  }
}

export function trialState(settings: SandboxProviderSettings) {
  const until = settings.trialUntil;
  const missing = !settings.hasKey ? "E2B" : !settings.hasSailboxKey ? "Sailbox" : undefined;
  return {
    active: until !== undefined && !missing,
    until: until === undefined ? null : new Date(until).toISOString(),
    ...(until !== undefined && missing && { paused: `Missing ${missing} key` }),
  };
}

export type TrialFeature = "desktop" | "preview" | "routing" | "antigravity" | "profile";

export function trialArm(random = Math.random()): SandboxProvider {
  return random < 1 / 3 ? "cloudflare" : random < 2 / 3 ? "e2b" : "sailbox";
}

// agent-default (not a user rule): 2026-12-30 — signs a first task already needs the Cloudflare image.
export function needsFullImage(task: string): boolean {
  return /\b(?:desktop|agent-browser|cua-driver|chrom(?:e|ium)|browser|playwright|puppeteer|previews?|portal|antigravity|network[_ ]rout(?:e|ing))\b/i.test(
    task,
  );
}

export function requestedFeature(name: string, args: unknown): TrialFeature | undefined {
  if (!isJsonObject(args)) {
    return undefined;
  }
  switch (name) {
    case "ui":
      return args["kind"] === "desktop" && isJsonObject(args["data"]) ? "desktop" : undefined;
    case "type_secret":
    case "keep_secret":
    case "connect_account":
      return "desktop";
    case "portal":
      return args["action"] === "open" ? "preview" : undefined;
    default:
      return undefined;
  }
}

/** Concurrent coding tools can finish on the old VM. A feature request and all later tools share the cold start. */
export class TrialHandoff {
  readonly #running = new Set<Promise<void>>();
  #handoff: Promise<void> | undefined;

  async run<T>(work: () => Promise<T>): Promise<T> {
    while (this.#handoff) {
      await this.#handoff;
    }
    const { promise, resolve } = Promise.withResolvers<void>();
    this.#running.add(promise);
    try {
      return await work();
    } finally {
      this.#running.delete(promise);
      resolve();
    }
  }

  move(work: () => Promise<void>): Promise<void> {
    this.#handoff ??= Promise.all(this.#running)
      .then(work)
      .finally(() => {
        this.#handoff = undefined;
      });
    return this.#handoff;
  }
}
