import { expect, it } from "vite-plus/test";
import { logoOf, makerOf, providerLogoOf } from "../web/maker-logos";

it("knows who made a model, whoever offers it", () => {
  const makers = [
    "anthropic/claude-opus-5-5",
    "amazon-bedrock/eu.anthropic.claude-sonnet-5-5",
    "openai-codex/gpt-6.3-astra",
    "antigravity/default",
    "antigravity/gemini-4-neon",
    "openrouter/google/gemma-4-27b",
    "openrouter/deepseek/deepseek-r1-distill-llama-70b",
    "nvidia/nvidia/llama-3.1-nemotron-70b",
    "kimi-coding/k3",
    "openrouter/z-ai/glm-5",
    "openrouter/openrouter/auto",
  ].map(makerOf);
  expect(makers).toEqual([
    "claude",
    "claude",
    "openai",
    "antigravity",
    "antigravity",
    "google",
    "deepseek",
    "nvidia",
    "kimi",
    "zai",
    undefined,
  ]);
  expect(logoOf("openrouter/openrouter/auto")).toBeUndefined();
  expect(logoOf("xai/grok-5")).toMatch(/^M/);
});

it("has a logo for a provider that sells others' models too", () => {
  expect(providerLogoOf("anthropic")).toBe(logoOf("anthropic/claude-opus-5-5"));
  expect(providerLogoOf("xai")).toBe(logoOf("xai/grok-5"));
  expect(providerLogoOf("opencode-go")).toMatch(/^M/);
  expect(providerLogoOf("custom-house")).toBeUndefined();
});
