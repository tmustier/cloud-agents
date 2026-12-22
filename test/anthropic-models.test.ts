import { createModels } from "@earendil-works/pi-ai";
import { describe, expect, it } from "vite-plus/test";
import { anthropicProviderWithOpus56 } from "../src/anthropic-models.ts";

describe("Anthropic models", () => {
  it("offers Claude Opus 5.6 next to the built-in models", () => {
    const models = createModels();
    models.setProvider(anthropicProviderWithOpus56());
    const opus55 = models.getModel("anthropic", "claude-opus-5-5");
    expect(opus55).toBeDefined();
    expect(models.getModel("anthropic", "claude-opus-5-6")).toEqual({
      ...opus55,
      id: "claude-opus-5-6",
      name: "Claude Opus 5.6",
    });
  });
});
