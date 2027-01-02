import { zstdDecompressSync } from "node:zlib";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { createModels, normalizeContext } from "@earendil-works/pi-ai";
import { builtinProviders } from "@earendil-works/pi-ai/providers/all";
import { fauxAssistantMessage, fauxProvider } from "@earendil-works/pi-ai/providers/faux";
import { createRegistry, Harness, MemoryStorage } from "@earendil-works/pi-durable";
import { describe, expect, it, vi } from "vite-plus/test";
import { imageBlock } from "../src/message-images";
import {
  compactionSettings,
  DEFAULT_MODEL,
  DEFAULT_THINKING,
  modelOptions,
  modelProvider,
  modelProviders,
  parseModes,
  parseThinking,
  providerWithModes,
  persistentInstructions,
  readSettings,
  signIns,
} from "../src/models";
import { chatGptSignIn } from "./chatgpt";

const offeredBy = async (ids: ReadonlyArray<string>, plan?: Parameters<typeof modelOptions>[1]) =>
  modelOptions(new Set(ids), plan, await modelProviders(ids));

describe("models", () => {
  it("offers those of signed-in providers, the default among them", async () => {
    expect(await offeredBy(["github"])).toEqual([]);
    const models = await offeredBy(["anthropic"]);
    const usual = models.find((model) => model.id === DEFAULT_MODEL);
    expect(usual?.thinking).toContain(DEFAULT_THINKING);
    expect(models.every((model) => model.id.startsWith("anthropic/"))).toBe(true);
  });

  it("offers a ChatGPT subscription's models once signed in, by its sign-in alone", async () => {
    const models = await offeredBy(["openai-codex"]);
    expect(models.length).toBeGreaterThan(0);
    expect(models.every((model) => model.id.startsWith("openai-codex/"))).toBe(true);
    expect(signIns().find(({ provider }) => provider === "openai-codex")).toEqual({
      provider: "openai-codex",
      name: "OpenAI Codex",
      subscription: "OpenAI (ChatGPT Plus/Pro)",
      signsIn: true,
      takesKey: false,
    });
    expect(signIns().find(({ provider }) => provider === "anthropic")).toMatchObject({
      subscription: "Anthropic (Claude Pro/Max)",
      takesKey: true,
    });
    expect(signIns().find(({ provider }) => provider === "opencode-go")).toEqual({
      provider: "opencode-go",
      name: "OpenCode Go",
      signsIn: false,
      takesKey: true,
    });
  });

  it("offers every provider of Pi's that has chat models", async () => {
    const offered = new Set((await modelProviders()).map(({ id }) => id));
    expect(
      signIns()
        .map(({ provider }) => provider)
        .filter((id) => id !== "antigravity"),
    ).toEqual([...offered]);
    expect(
      builtinProviders()
        .map(({ id }) => id)
        .filter((id) => !offered.has(id)),
    ).toEqual(["typesafe"]);
    expect(signIns().find(({ provider }) => provider === "xai")).toEqual({
      provider: "xai",
      name: "xAI",
      subscription: "xAI (Grok/X subscription)",
      signsIn: true,
      takesKey: true,
    });
    expect(signIns().find(({ provider }) => provider === "radius")).toEqual({
      provider: "radius",
      name: "Radius",
      signsIn: true,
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
    const provider = await modelProvider("openai-codex");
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

  it("compacts at 500k tokens on models with bigger windows, and leaves the others to Pi", async () => {
    const { modelOverrides } = compactionSettings(
      (await modelProviders()).flatMap((provider) => provider.getModels()),
    );
    expect(modelOverrides?.[DEFAULT_MODEL]).toEqual({ reserveTokens: 500_000 });
    expect(modelOverrides).not.toHaveProperty(["openai-codex/gpt-6.3-astra"]);
    expect(modelOverrides).not.toHaveProperty(["openai-codex/gpt-6.2-sol"]);
    const options = await offeredBy(["anthropic", "openai-codex"], {
      models: [{ id: "gemini-4-neon", name: "Gemini 4 Neon", contextWindow: 1_048_576 }],
    });
    const limitOf = (id: string) => options.find((model) => model.id === id)?.compactsAt;
    expect(limitOf(DEFAULT_MODEL)).toBe(500_000);
    expect(limitOf("openai-codex/gpt-6.3-astra")).toBeUndefined();
    expect(options.find(({ id }) => id === "antigravity/gemini-4-neon")).toMatchObject({
      contextWindow: 1_048_576,
      compactsAt: undefined,
    });
  });

  it("starts a summary near 500k tokens of a 1M window, not before", async () => {
    const faux = fauxProvider({
      provider: "faux",
      models: [{ id: "big", contextWindow: 1_000_000, maxTokens: 1000 }],
    });
    let summaries = 0;
    const models = createModels();
    models.setProvider({
      ...faux.provider,
      streamSimple: (model, context, options) => {
        summaries += options?.cacheRetention === "none" ? 1 : 0;
        return faux.provider.streamSimple(model, context, options);
      },
    });
    const model = faux.getModel();
    const pi = await Harness.open(
      new MemoryStorage(),
      {
        models,
        registry: createRegistry(),
        settings: () => ({ compaction: compactionSettings([model]) }),
      },
      BACKGROUND_CONTEXT,
    );
    const conversation = await pi.root(BACKGROUND_CONTEXT, {
      agent: { model: { provider: model.provider, modelId: model.id } },
    });
    faux.setResponses(Array.from({ length: 8 }, () => fauxAssistantMessage("ok")));
    const say = async (tokens: number) => {
      await conversation.submit(
        { type: "input", content: "x".repeat(tokens * 4) },
        BACKGROUND_CONTEXT,
      );
      await conversation.waitForIdle(BACKGROUND_CONTEXT);
    };
    await say(300_000);
    await say(140_000);
    expect(summaries).toBe(0);
    await say(70_000);
    expect(summaries).toBe(1);
    await pi.close(BACKGROUND_CONTEXT);
  });

  it("offers acceleration and persistent effort only on the models that take them", async () => {
    const models = await offeredBy(["openai-codex", "anthropic", "openrouter", "opencode-go"]);
    const ids = (matching: typeof models) => matching.map(({ id }) => id).toSorted();
    const astra = "openai-codex/gpt-6.3-astra";
    expect(ids(models.filter(({ thinking }) => thinking.includes("persistent")))).toEqual([astra]);
    expect(ids(models.filter(({ speeds }) => speeds.includes("ultrafast")))).toEqual([
      "openai-codex/gpt-6-astra",
      "openai-codex/gpt-6.1-sol",
      "openai-codex/gpt-6.2-astra",
      "openai-codex/gpt-6.2-sol",
    ]);
    expect(await parseModes(astra, "persistent", "fast")).toEqual({
      thinking: "persistent",
      speed: "fast",
    });
    for (const bad of await Promise.all([
      parseModes(astra, undefined, "ultrafast"),
      parseModes(astra, "medium", true),
      parseModes(DEFAULT_MODEL, undefined, "fast"),
      parseModes("openai-codex/gpt-6.2-astra", "persistent", "fast"),
    ])) {
      expect(bad).toHaveProperty("error");
    }
    const settings = (given: Parameters<typeof readSettings>[0]) =>
      readSettings(given, DEFAULT_MODEL, models);
    expect(await settings({ model: astra, thinking: "persistent" })).toEqual({
      model: astra,
      thinking: "persistent",
    });
    expect(await settings({ thinking: "high" })).toEqual({ thinking: "high" });
    expect(await settings({ thinking: "persistent" })).toHaveProperty("error");
    expect(await settings({ model: "nobody/none" })).toHaveProperty("error");
  });

  it("renews the 24-hour Persistent working window every twelve hours", () => {
    const halfDay = 12 * 60 * 60 * 1000;
    expect(persistentInstructions(0, halfDay - 1)).toContain("1970-01-02T00:00:00");
    expect(persistentInstructions(0, halfDay)).toContain("1970-01-02T12:00:00");
  });

  it("appends the Opus 4.6 Fast beta without losing the other betas or speeding up unrelated requests", async () => {
    const provider = await modelProvider("anthropic");
    const model = provider?.getModels().find(({ id }) => id === "claude-opus-4-6");
    if (!provider || !model) {
      throw new Error("missing Opus 4.6");
    }
    const wrapped = providerWithModes(provider, async (session) =>
      session === "root" ? { provider: provider.id, modelId: model.id, speed: "fast" } : undefined,
    );
    const sent: Array<{ beta: string | null; body: unknown }> = [];
    for (const sessionId of ["root", "other"]) {
      await wrapped
        .streamSimple(
          model,
          normalizeContext({ messages: [{ role: "user", content: "Hello", timestamp: 0 }] }),
          {
            apiKey: "offline",
            sessionId,
            headers: { "anthropic-beta": "existing-beta" },
            maxRetries: 0,
            fetch: async (input, init) => {
              const request = new Request(input, init);
              sent.push({
                beta: request.headers.get("anthropic-beta"),
                body: await request.json(),
              });
              return new Response("{}", { status: 400 });
            },
          },
        )
        .result();
    }
    expect(sent[0]?.body).toMatchObject({ speed: "fast" });
    expect(sent[0]?.beta).toContain("fast-mode-2026-02-01");
    expect(sent[0]?.beta).toContain("existing-beta");
    expect(sent[1]?.body).not.toHaveProperty("speed");
    expect(JSON.stringify(sent[1]?.body)).toContain('"ttl":"1h"');
    expect(sent[1]?.beta).not.toContain("fast-mode");
  });

  it("keeps Fast speed on compaction requests without applying Persistent effort", async () => {
    const provider = await modelProvider("openai-codex");
    const model = provider?.getModels().find(({ id }) => id === "gpt-6.3-astra");
    if (!provider || !model) {
      throw new Error("missing GPT-6.3 Astra");
    }
    const wrapped = providerWithModes(provider, async () => ({
      provider: provider.id,
      modelId: model.id,
      speed: "fast",
      persistent: true,
    }));
    const models = createModels({ credentials: chatGptSignIn() });
    models.setProvider(wrapped);
    const bodies: Array<unknown> = [];
    const ask = (cacheRetention?: "none") =>
      models.completeSimple(
        model,
        { messages: [{ role: "user", content: "Hello", timestamp: 0 }] },
        {
          sessionId: "root",
          reasoning: "medium",
          ...(cacheRetention !== undefined && { cacheRetention }),
          maxRetries: 0,
          fetch: async (input, init) => {
            const request = new Request(input, init);
            const bytes = new Uint8Array(await request.arrayBuffer());
            const decoded =
              request.headers.get("content-encoding") === "zstd"
                ? zstdDecompressSync(bytes)
                : bytes;
            bodies.push(JSON.parse(new TextDecoder().decode(decoded)));
            return new Response("{}", { status: 400 });
          },
        },
      );
    await ask();
    await ask("none");
    expect(bodies[0]).toMatchObject({
      service_tier: "priority",
      reasoning: { effort: "disabled" },
    });
    expect(bodies[1]).toMatchObject({
      service_tier: "priority",
      reasoning: { effort: "medium" },
    });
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
