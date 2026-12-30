import type { SandboxProvider, SandboxProviderSettings } from "../src/sandbox-provider.ts";
import { providerIn } from "./model-families.ts";

export function sandboxChoice(
  settings: SandboxProviderSettings | undefined,
  picked: SandboxProvider | undefined,
  repo: string | undefined,
  profile: string | undefined,
  model: string | undefined,
) {
  const requires =
    repo !== undefined
      ? "Repositories"
      : profile !== undefined
        ? "Chrome profiles"
        : providerIn(model ?? "") === "antigravity"
          ? "Antigravity models"
          : undefined;
  const unavailable =
    requires !== undefined
      ? `${requires} need Cloudflare.`
      : settings?.hasKey === false
        ? "Add an E2B API key in Settings → Platform keys."
        : undefined;
  const automatic = unavailable === undefined ? settings?.provider : "cloudflare";
  return { automatic, unavailable, conflict: picked === "e2b" ? unavailable : undefined };
}
