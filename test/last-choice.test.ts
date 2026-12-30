// @vitest-environment jsdom
import { describe, expect, it, vi } from "vite-plus/test";

vi.stubGlobal("matchMedia", () => ({
  matches: false,
  addEventListener() {},
  removeEventListener() {},
}));

const { lastChoice } = await import("../web/last-choice.ts");

describe("lastChoice", () => {
  it("returns undefined when 0 models are configured instead of fabricating a default", () => {
    expect(
      lastChoice({
        default: { model: "anthropic/claude-opus-5-5", thinking: "medium" },
        models: [],
      }),
    ).toBeUndefined();
  });

  it("falls back to the first configured model when the server default is absent", () => {
    const picked = lastChoice({
      default: { model: "anthropic/claude-opus-5-5", thinking: "medium" },
      models: [
        {
          id: "xai/grok-4.7",
          name: "Grok 4.7",
          provider: "xAI",
          thinking: ["off", "low", "medium", "high"],
          speeds: ["standard"],
          contextWindow: 131_072,
        },
      ],
    });
    expect(picked).toEqual({ model: "xai/grok-4.7", thinking: "medium", speed: "standard" });
  });
});
