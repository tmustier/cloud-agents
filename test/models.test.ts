import { describe, expect, it } from "vite-plus/test";
import { imageBlock } from "../src/message-images";
import { DEFAULT_MODEL, DEFAULT_THINKING, modelOptions, parseThinking } from "../src/models";

describe("models", () => {
  it("offers those of signed-in providers, the default among them", () => {
    expect(modelOptions(new Set(["github"]))).toEqual([]);
    const models = modelOptions(new Set(["anthropic"]));
    const usual = models.find((model) => model.id === DEFAULT_MODEL);
    expect(usual?.thinking).toContain(DEFAULT_THINKING);
    expect(models.every((model) => model.id.startsWith("anthropic/"))).toBe(true);
  });

  it("knows a thinking level from anything else", () => {
    expect(parseThinking("high")).toBe("high");
    expect(parseThinking("extreme")).toBeUndefined();
    expect(parseThinking(3)).toBeUndefined();
  });
});

function png(width: number, height: number): ArrayBuffer {
  const bytes = new Uint8Array(33);
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]);
  const data = new DataView(bytes.buffer);
  data.setUint32(16, width);
  data.setUint32(20, height);
  return bytes.buffer;
}

it("gives the model only pictures it takes", async () => {
  const file = { contentType: "image/png", size: 33 };
  expect(await imageBlock(file, async () => png(800, 600))).toMatchObject({ type: "image" });
  expect(await imageBlock(file, async () => png(4000, 600))).toBeUndefined();
  expect(await imageBlock({ ...file, size: 9_000_000 }, async () => png(8, 6))).toBeUndefined();
  expect(
    await imageBlock({ ...file, contentType: "text/plain" }, async () => png(8, 6)),
  ).toBeUndefined();
});
