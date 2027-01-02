import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { askSorter, sorterOf } from "../src/ask-sorter.ts";
import { modelOptions, modelProviders } from "../src/models.ts";
import { NO_PROVIDERS } from "../src/own-providers.ts";
import type { CustomProvider } from "../src/own-providers.ts";
import { sortContext } from "../src/sorting.ts";

const HOUSE: CustomProvider = {
  id: "custom-house",
  name: "House",
  baseUrl: "https://models.example.test/v1",
  api: "openai-completions",
  models: ["small", "large"],
};

const ANSWER = '{"parts":[]}';
const asked: Array<unknown> = [];
let status = 200;

const completion = () =>
  new Response(
    [
      { choices: [{ index: 0, delta: { role: "assistant", content: ANSWER } }] },
      { choices: [{ index: 0, delta: {}, finish_reason: "stop" }] },
    ]
      .map((chunk) => `data: ${JSON.stringify({ id: "1", ...chunk })}\n\n`)
      .join("") + "data: [DONE]\n\n",
    { headers: { "content-type": "text/event-stream" } },
  );

beforeEach(() => {
  asked.length = 0;
  status = 200;
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init);
    const body: unknown = await request.json();
    asked.push([new URL(request.url).host, body]);
    return status === 200 ? completion() : new Response("no", { status });
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const offered = async () =>
  modelOptions(
    new Set(["anthropic", "openai-codex"]),
    { models: [{ id: "gemini-4-neon", name: "Gemini 4 Neon" }] },
    await modelProviders(["anthropic", "openai-codex"]),
  );

const sort = (picked: string) =>
  askSorter(sortContext("fix the tap", [], [], []), picked, {
    providers: async () => ({ ...NO_PROVIDERS, custom: [HOUSE] }),
    credential: async () => ({ type: "api_key", key: "k-1" }),
    offered,
  });

describe("the model that sorts what is said", () => {
  it("is the picked one, also of a provider of the owner's own", async () => {
    expect(await sort("custom-house/large")).toBe(ANSWER);
    expect(asked).toEqual([["models.example.test", expect.objectContaining({ model: "large" })]]);
  });

  it("is no other when the picked one fails", async () => {
    status = 400;
    expect(await sort("custom-house/large")).toBeUndefined();
    expect(asked.length).toBeGreaterThan(0);
    expect(asked.every((one) => JSON.stringify(one).includes('"model":"large"'))).toBe(true);
  });

  it("is the default of the others for Antigravity, which only runs as an agent", async () => {
    const models = await offered();
    expect(models.some(({ id }) => id === "antigravity/gemini-4-neon")).toBe(true);
    expect(await sorterOf("antigravity/gemini-4-neon", offered)).toBe("anthropic/claude-opus-5-5");
    const only = async () => models.filter(({ id }) => id.startsWith("antigravity/"));
    expect(await sorterOf("antigravity/gemini-4-neon", only)).toBeUndefined();
  });
});
