import { getSupportedThinkingLevels } from "@earendil-works/pi-ai";
import type { ModelThinkingLevel, Provider } from "@earendil-works/pi-ai";
import { anthropicProvider } from "@earendil-works/pi-ai/providers/anthropic";
import { opencodeGoProvider } from "@earendil-works/pi-ai/providers/opencode-go";
import { openrouterProvider } from "@earendil-works/pi-ai/providers/openrouter";
import type { ModelOption } from "./protocol";

export const DEFAULT_MODEL = "anthropic/claude-opus-5-5";
export const DEFAULT_THINKING = "medium";

const LEVELS: ReadonlyArray<ModelThinkingLevel> = [
  "off",
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
];

export function modelProviders(): Array<Provider> {
  return [anthropicProvider(), openrouterProvider(), opencodeGoProvider()];
}

/** The models of the providers in `signedIn`. */
export function modelOptions(signedIn: ReadonlySet<string>): Array<ModelOption> {
  return modelProviders()
    .filter((provider) => signedIn.has(provider.id))
    .flatMap((provider) =>
      provider.getModels().map((model) => ({
        id: `${provider.id}/${model.id}`,
        name: model.name,
        provider: provider.name,
        thinking: getSupportedThinkingLevels(model),
        contextWindow: model.contextWindow,
      })),
    );
}

export function parseThinking(value: unknown): ModelThinkingLevel | undefined {
  return LEVELS.find((level) => level === value);
}
