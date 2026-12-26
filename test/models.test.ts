import { createModels } from "@earendil-works/pi-ai";
import { describe, expect, it, vi } from "vite-plus/test";
import { imageBlock } from "../src/message-images";
import {
  DEFAULT_MODEL,
  DEFAULT_THINKING,
  modelOptions,
  modelProviders,
  parseThinking,
  signIns,
} from "../src/models";
import { chatGptSignIn } from "./chatgpt";

describe("models", () => {
  it("offers those of signed-in providers, the default among them", () => {
    expect(modelOptions(new Set(["github"]))).toEqual([]);
    const models = modelOptions(new Set(["anthropic"]));
    const usual = models.find((model) => model.id === DEFAULT_MODEL);
    expect(usual?.thinking).toContain(DEFAULT_THINKING);
    expect(models.every((model) => model.id.startsWith("anthropic/"))).toBe(true);
  });

  it("offers a ChatGPT subscription's models once signed in, by its sign-in alone", () => {
    const models = modelOptions(new Set(["openai-codex"]));
    expect(models.length).toBeGreaterThan(0);
    expect(models.every((model) => model.id.startsWith("openai-codex/"))).toBe(true);
    expect(signIns().find(({ provider }) => provider === "openai-codex")).toEqual({
      provider: "openai-codex",
      name: "OpenAI Codex",
      subscription: "OpenAI (ChatGPT Plus/Pro)",
      takesKey: false,
    });
    expect(signIns().find(({ provider }) => provider === "anthropic")).toMatchObject({
      subscription: "Anthropic (Claude Pro/Max)",
      takesKey: true,
    });
    expect(signIns().find(({ provider }) => provider === "opencode-go")).toEqual({
      provider: "opencode-go",
      name: "OpenCode Go",
      takesKey: true,
    });
  });

  it("asks a ChatGPT subscription over server-sent events, never a socket", async () => {
    const sockets: Array<string> = [];
    vi.stubGlobal(
      "WebSocket",
      class {
        constructor(url: string) {
          sockets.push(url);
          throw new Error("A Worker opens no socket with headers");
        }
      },
    );
    const provider = modelProviders().find(({ id }) => id === "openai-codex");
    const model = provider?.getModels()[0];
    if (provider === undefined || model === undefined) {
      throw new Error("no ChatGPT models");
    }
    const asked: Array<{ url: string; accept: string | null }> = [];
    const models = createModels({ credentials: chatGptSignIn() });
    models.setProvider(provider);
    await models.completeSimple(
      model,
      { messages: [{ role: "user", content: "Hello", timestamp: 0 }] },
      {
        maxRetries: 0,
        fetch: async (input, init) => {
          const request = new Request(input, init);
          asked.push({ url: request.url, accept: request.headers.get("accept") });
          return new Response("{}", { status: 400 });
        },
      },
    );
    vi.unstubAllGlobals();
    expect(sockets).toEqual([]);
    expect(asked).toEqual([
      { url: "https://chatgpt.com/backend-api/codex/responses", accept: "text/event-stream" },
    ]);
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
