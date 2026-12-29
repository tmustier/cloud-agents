import type { JsonObject } from "@earendil-works/pi-durable";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { compactionSettings, modelOptions, modelProviders, modelsOf } from "../src/models.ts";
import { customProvider, NO_PROVIDERS, readCustomProvider, withOwn } from "../src/own-providers.ts";

const HOUSE = {
  name: "Our Gateway!",
  baseUrl: "https://models.example.test/v1/",
  api: "openai-completions",
};

const house = () => {
  const read = readCustomProvider(HOUSE);
  if ("error" in read) {
    throw new Error(read.error);
  }
  return read;
};

const list = async (of: Parameters<typeof customProvider>[0]) => {
  let kept: unknown;
  await customProvider(of).refreshModels?.({
    credential: { type: "api_key", key: "k-1" },
    allowNetwork: true,
    signal: new AbortController().signal,
    publish: async ({ persist }) => {
      kept = persist?.models;
      return true;
    },
  });
  return kept;
};

afterEach(() => vi.unstubAllGlobals());

describe("a model provider of the owner's own", () => {
  it("has an id that no provider of Pi's and no other key can have", () => {
    expect(house()).toEqual({
      id: "custom-our-gateway",
      name: "Our Gateway!",
      baseUrl: "https://models.example.test/v1",
      api: "openai-completions",
    });
    expect(modelProviders().filter(({ id }) => id.startsWith("custom-"))).toEqual([]);
  });

  it("is refused without a name, a safe address or an API that Pi speaks", () => {
    const wrongs: Array<JsonObject> = [
      { name: "!" },
      { name: null },
      { baseUrl: "http://models.example.test" },
      { api: "smoke-signals" },
      { models: "one" },
    ];
    for (const wrong of wrongs) {
      expect(readCustomProvider({ ...HOUSE, ...wrong })).toHaveProperty("error");
    }
  });

  it("lists its models with its key, taking the window each server names in its own way", async () => {
    const asked: Array<Request> = [];
    vi.stubGlobal("fetch", async (input: RequestInfo, init?: RequestInit) => {
      asked.push(new Request(input, init));
      return Response.json({
        data: [
          { id: "a", context_length: 1_000_000, supported_parameters: ["reasoning"] },
          { id: "b", max_model_len: 8000 },
          { id: "c", display_name: "Sea" },
          { object: "no id" },
        ],
      });
    });
    expect(await list(house())).toMatchObject([
      { id: "a", contextWindow: 1_000_000, reasoning: true },
      { id: "b", contextWindow: 8000, maxTokens: 8000, reasoning: false },
      { id: "c", name: "Sea", contextWindow: 128_000 },
    ]);
    expect(asked[0]?.url).toBe("https://models.example.test/v1/models");
    expect(asked[0]?.headers.get("authorization")).toBe("Bearer k-1");
    await list({ ...house(), baseUrl: "https://a.example.test", api: "anthropic-messages" });
    expect(asked[1]?.url).toBe("https://a.example.test/v1/models");
    expect(asked[1]?.headers.get("x-api-key")).toBe("k-1");
  });

  it("offers the models it listed or its owner named, and compacts those with a big window", async () => {
    const [model] = customProvider({ ...house(), models: ["named"] }).getModels();
    if (model === undefined) {
      throw new Error("no model");
    }
    const big = { ...model, id: "big", contextWindow: 1_000_000 };
    const providers = await withOwn([], {
      ...NO_PROVIDERS,
      custom: [house(), { ...house(), id: "custom-named", models: ["one"] }],
      catalogues: { "custom-our-gateway": { models: [big] } },
    });
    const signedIn = new Set(["custom-our-gateway", "custom-named"]);
    expect(modelOptions(signedIn, undefined, providers)).toMatchObject([
      { id: "custom-our-gateway/big", provider: "Our Gateway!", compactsAt: 500_000 },
      { id: "custom-named/one" },
    ]);
    expect(
      compactionSettings(providers.flatMap((provider) => provider.getModels())).modelOverrides,
    ).toHaveProperty(["custom-our-gateway/big"]);
  });
});

it("offers only what a sign-in may use, and Pi's models while Control can't say", async () => {
  const [first] =
    modelProviders()
      .find(({ id }) => id === "github-copilot")
      ?.getModels() ?? [];
  const control = {
    credentialInfo: async () => [
      { provider: "github-copilot", type: "oauth" as const, updatedAt: 0 },
    ],
    antigravityPlan: async () => undefined,
    ownProviders: async () => ({
      ...NO_PROVIDERS,
      allowed: { "github-copilot": [first?.id ?? ""] },
    }),
  };
  expect((await modelsOf(control, "ada")).map(({ id }) => id)).toEqual([
    `github-copilot/${first?.id}`,
  ]);
  const old = {
    ...control,
    ownProviders: () => Promise.reject(new Error("The RPC receiver does not implement it")),
  };
  vi.spyOn(console, "error").mockImplementation(() => {});
  expect((await modelsOf(old, "ada")).length).toBeGreaterThan(1);
});
