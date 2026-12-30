import { expect, it } from "vite-plus/test";
import type { ModelOption } from "../src/protocol.ts";
import {
  byUsageThenName,
  compareNames,
  groupByMaker,
  mainPicks,
  orderOlder,
  usageFrom,
} from "../web/model-order.ts";
import type { UsedAgent } from "../web/model-order.ts";

const option = (id: string, name: string, provider = "Provider"): ModelOption => ({
  id,
  name,
  provider,
  thinking: ["off", "low", "medium", "high"],
  speeds: ["standard"],
  contextWindow: 400_000,
});

const run = (model: string, createdAt: number, more: Partial<UsedAgent> = {}): UsedAgent => ({
  model,
  createdAt,
  startedIn: "page",
  ...more,
});

const fitChoice = (_model: ModelOption | undefined, id: string) => ({
  model: id,
  thinking: "medium",
  speed: "standard" as const,
});

it("sorts names in natural alphabetical order", () => {
  const names = [
    "GPT-6.2 Sol",
    "GPT-6 Luna",
    "GPT-6.1 Terra",
    "GPT-6.3 Astra",
    "MiniMax M10",
    "MiniMax M3",
  ];
  expect(names.toSorted(compareNames)).toEqual([
    "GPT-6 Luna",
    "GPT-6.1 Terra",
    "GPT-6.2 Sol",
    "GPT-6.3 Astra",
    "MiniMax M3",
    "MiniMax M10",
  ]);
});

it("counts only the agents the user started in the page", () => {
  const usage = usageFrom([
    run("anthropic/claude-opus-5-6", 100),
    run("anthropic/claude-opus-5-6", 200),
    run("antigravity/gemini-4-neon", 300),
    run("openai-codex/gpt-6.3-astra", 400, { startedIn: undefined }),
    run("anthropic/claude-sonnet-5-6", 450, { startedIn: undefined }),
    run("xai/grok-4.7", 500, { access: "prompt" }),
  ]);
  expect([...usage.models]).toEqual([
    ["anthropic/claude-opus-5-6", { count: 2, lastAt: 200 }],
    ["antigravity/gemini-4-neon", { count: 1, lastAt: 300 }],
  ]);
  expect([...usage.providers]).toEqual([
    ["anthropic", { count: 2, lastAt: 200 }],
    ["antigravity", { count: 1, lastAt: 300 }],
  ]);
});

it("orders providers and models by usage, then alphabetically", () => {
  const usage = usageFrom([
    run("antigravity/gemini-4-neon", 100),
    run("anthropic/claude-opus-5-6", 200),
    run("anthropic/claude-opus-5-6", 300),
    run("openai-codex/gpt-6.3-astra", 250),
  ]);
  const providers = [
    { id: "xai", name: "Grok" },
    { id: "radius", name: "Radius" },
    { id: "openai-codex", name: "GPT" },
    { id: "opencode-go", name: "OpenCode Go" },
    { id: "anthropic", name: "Claude" },
    { id: "antigravity", name: "Gemini" },
  ];
  expect(
    byUsageThenName(
      providers,
      ({ id }) => id,
      ({ name }) => name,
      usage.providers,
    ).map(({ name }) => name),
  ).toEqual(["Claude", "GPT", "Gemini", "Grok", "OpenCode Go", "Radius"]);

  const gpt = [
    option("openai-codex/gpt-6-luna", "GPT-6 Luna"),
    option("openai-codex/gpt-6.2-sol", "GPT-6.2 Sol"),
    option("openai-codex/gpt-6.1-terra", "GPT-6.1 Terra"),
    option("openai-codex/gpt-6.3-astra", "GPT-6.3 Astra"),
  ];
  expect(
    byUsageThenName(
      gpt,
      ({ id }) => id,
      ({ name }) => name,
      usage.models,
    ).map(({ name }) => name),
  ).toEqual(["GPT-6.3 Astra", "GPT-6 Luna", "GPT-6.1 Terra", "GPT-6.2 Sol"]);
});

it("orders older models by usage, then family alphabetically with newest version first", () => {
  const usage = usageFrom([run("anthropic/claude-sonnet-5", 100)]);
  const older = [
    option("anthropic/claude-opus-4-8", "Claude Opus 4.8"),
    option("anthropic/claude-opus-5-5", "Claude Opus 5.5"),
    option("anthropic/claude-fable-5", "Claude Fable 5"),
    option("anthropic/claude-fable-5-1", "Claude Fable 5.1"),
    option("anthropic/claude-sonnet-5", "Claude Sonnet 5"),
    option("anthropic/claude-opus-5", "Claude Opus 5"),
  ];
  expect(
    orderOlder(
      older,
      ({ id }) => id,
      ({ name }) => name,
      usage.models,
    ).map(({ name }) => name),
  ).toEqual([
    "Claude Sonnet 5",
    "Claude Fable 5.1",
    "Claude Fable 5",
    "Claude Opus 5.5",
    "Claude Opus 5",
    "Claude Opus 4.8",
  ]);
});

it("builds main picks from usage and recent picks, skipping superseded versions unless active or recent", () => {
  const models = [
    option("anthropic/claude-opus-5-6", "Claude Opus 5.6", "Anthropic"),
    option("anthropic/claude-opus-5-5", "Claude Opus 5.5", "Anthropic"),
    option("anthropic/claude-sonnet-5-6", "Claude Sonnet 5.6", "Anthropic"),
    option("anthropic/claude-haiku-5-5", "Claude Haiku 5.5", "Anthropic"),
    option("antigravity/gemini-4-neon", "Gemini Neon", "Google Antigravity"),
    option("openai-codex/gpt-6.3-astra", "GPT-6.3 Astra", "OpenAI Codex"),
    option("xai/grok-4.7", "Grok 4.7", "xAI"),
  ];
  const newestIds = new Set(models.flatMap(({ id }) => (id.endsWith("opus-5-5") ? [] : [id])));
  const usage = usageFrom([
    ...Array.from({ length: 10 }, (_, i) => run("anthropic/claude-opus-5-6", 100 + i)),
    ...Array.from({ length: 8 }, (_, i) => run("anthropic/claude-opus-5-5", 200 + i)),
    ...Array.from({ length: 6 }, (_, i) => run("antigravity/gemini-4-neon", 300 + i)),
    ...Array.from({ length: 4 }, (_, i) => run("anthropic/claude-sonnet-5-6", 400 + i)),
    ...Array.from({ length: 3 }, (_, i) => run("openai-codex/gpt-6.3-astra", 500 + i)),
    ...Array.from({ length: 2 }, (_, i) => run("anthropic/claude-haiku-5-5", 600 + i)),
  ]);

  const picks = mainPicks({
    models,
    newestIds,
    value: { model: "antigravity/gemini-4-neon", thinking: "high", speed: "standard" },
    recent: [
      { model: "antigravity/gemini-4-neon", thinking: "high", speed: "standard" },
      { model: "anthropic/claude-opus-5-6", thinking: "max", speed: "standard" },
    ],
    usage,
    fitChoice,
  });
  expect(picks.map((one) => [one.choice.model, one.choice.thinking, one.hasSavedMode])).toEqual([
    ["anthropic/claude-opus-5-6", "max", true],
    ["antigravity/gemini-4-neon", "high", true],
    ["anthropic/claude-sonnet-5-6", "medium", false],
    ["openai-codex/gpt-6.3-astra", "medium", false],
    ["anthropic/claude-haiku-5-5", "medium", false],
  ]);

  const withUnusedActive = mainPicks({
    models,
    newestIds,
    value: { model: "xai/grok-4.7", thinking: "high", speed: "standard" },
    recent: [],
    usage,
    fitChoice,
  });
  expect(withUnusedActive.map(({ choice }) => choice.model)).toEqual([
    "xai/grok-4.7",
    "anthropic/claude-opus-5-6",
    "antigravity/gemini-4-neon",
    "anthropic/claude-sonnet-5-6",
    "openai-codex/gpt-6.3-astra",
  ]);

  const noUsageRecentOnly = mainPicks({
    models,
    newestIds,
    value: { model: "xai/grok-4.7", thinking: "low", speed: "standard" },
    recent: [{ model: "anthropic/claude-haiku-5-5", thinking: "high", speed: "standard" }],
    usage: usageFrom([]),
    fitChoice,
  });
  expect(noUsageRecentOnly.map(({ choice }) => [choice.model, choice.thinking])).toEqual([
    ["xai/grok-4.7", "low"],
    ["anthropic/claude-haiku-5-5", "high"],
  ]);

  const onlyOne = mainPicks({
    models,
    newestIds,
    value: { model: "anthropic/claude-opus-5-6", thinking: "medium", speed: "standard" },
    recent: [],
    usage: usageFrom([]),
    fitChoice,
  });
  expect(onlyOne).toEqual([]);

  const singleIncluded = mainPicks({
    models,
    newestIds,
    value: { model: "anthropic/claude-opus-5-6", thinking: "medium", speed: "standard" },
    recent: [],
    usage: usageFrom([]),
    fitChoice,
    includeSingle: true,
  });
  expect(singleIncluded.map(({ choice }) => choice.model)).toEqual(["anthropic/claude-opus-5-6"]);
});

it("groups large multi-maker providers by maker in usage-then-alphabetical order with Other last", () => {
  const radius = [
    option("radius/claude-opus-5-6", "Claude Opus 5.6", "Radius"),
    option("radius/claude-sonnet-5-6", "Claude Sonnet 5.6", "Radius"),
    option("radius/deepseek-v4.1-flash", "DeepSeek V4.1 Flash", "Radius"),
    option("radius/gemini-4-neon", "Gemini 4 Neon", "Radius"),
    option("radius/gpt-6.3-astra", "GPT-6.3 Astra", "Radius"),
    option("radius/grok-4.7", "Grok 4.7", "Radius"),
    option("radius/recursive/flint", "Flint", "Radius"),
  ];
  const usage = usageFrom([
    run("radius/gpt-6.3-astra", 200),
    run("radius/gpt-6.3-astra", 300),
    run("radius/gemini-4-neon", 100),
  ]);
  const grouped = groupByMaker(radius, ({ id }) => id, usage.models);
  expect(grouped?.map(({ label, items }) => [label, items.map(({ name }) => name)])).toEqual([
    ["GPT", ["GPT-6.3 Astra"]],
    ["Gemini", ["Gemini 4 Neon"]],
    ["Claude", ["Claude Opus 5.6", "Claude Sonnet 5.6"]],
    ["DeepSeek", ["DeepSeek V4.1 Flash"]],
    ["Grok", ["Grok 4.7"]],
    ["Other", ["Flint"]],
  ]);

  // Single-maker or small providers are left flat.
  expect(
    groupByMaker(
      Array.from({ length: 8 }, (_, i) => option(`anthropic/claude-${i}`, `Claude ${i}`)),
      ({ id }) => id,
      usage.models,
    ),
  ).toBeUndefined();
  expect(groupByMaker(radius.slice(0, 4), ({ id }) => id, usage.models)).toBeUndefined();
});
