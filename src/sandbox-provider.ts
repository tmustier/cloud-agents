export type SandboxProvider = "cloudflare" | "e2b" | "sailbox";
export type SandboxProviderSettings = {
  provider: SandboxProvider;
  hasKey: boolean;
  hasSailboxKey?: boolean;
  trialUntil?: number;
};

export function isSandboxProvider(value: unknown): value is SandboxProvider {
  return value === "cloudflare" || value === "e2b" || value === "sailbox";
}

export const E2B_NO_KEY = "Add an E2B API key first (cloud-agents creds key e2b).";
export const E2B_UNSUPPORTED =
  "E2B cannot run on a paired runner or use Chrome profiles, runner network routes or Antigravity.";

export const SAILBOX_NO_KEY = "Add a Sailbox API key first (cloud-agents creds key sailbox).";
export const SAILBOX_UNSUPPORTED =
  "Sailbox cannot run on a paired runner or use Chrome profiles, runner network routes or Antigravity.";
