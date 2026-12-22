import type { Model, Provider } from "@earendil-works/pi-ai";
import { anthropicProvider } from "@earendil-works/pi-ai/providers/anthropic";

const OPUS_5_6 = "claude-opus-5-6";

/**
 * pi-ai 1.8 predates Claude Opus 5.6, and `agents` pins pi-ai to a version without it. pi-ai 1.11
 * lists 5.6 with the same settings as 5.5, so this can go once `agents` allows pi-ai 1.11.
 */
export function anthropicProviderWithOpus56(): Provider<"anthropic-messages"> {
  const provider = anthropicProvider();
  const catalog = provider.getModels();
  if (catalog.some((model) => model.id === OPUS_5_6)) {
    return provider;
  }
  const extra = catalog
    .filter((model) => model.id === "claude-opus-5-5")
    .map((model): Model<"anthropic-messages"> => ({
      ...model,
      id: OPUS_5_6,
      name: "Claude Opus 5.6",
    }));
  const allModels = [...(provider.getAllModels?.() ?? catalog), ...extra];
  const chatModels = [...catalog, ...extra];
  return { ...provider, getModels: () => chatModels, getAllModels: () => allModels };
}
