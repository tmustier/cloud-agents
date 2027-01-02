import { createAssistantMessageEventStream, normalizeContext } from "@earendil-works/pi-ai";
import type { AssistantMessage, Message, TranscriptContext } from "@earendil-works/pi-ai";
import { fauxAssistantMessage, fauxProvider } from "@earendil-works/pi-ai/providers/faux";
import { expect, it } from "vite-plus/test";
import { givenToCli } from "../src/antigravity/provider.ts";
import { groupsOf, partsOf, sumOfParts } from "../src/context-parts.ts";
import type { StartingContext } from "../src/context-parts.ts";
import { RENEWAL } from "../src/miss-counter.ts";
import { isFirstRequest, StartingContexts } from "../src/starting-context.ts";

const CLAUDE = { provider: "anthropic", id: "claude-opus-5-6", api: "anthropic-messages" };
const CODEX = { provider: "openai-codex", id: "gpt-6.3-astra", api: "openai-codex-responses" };
const NEON = { provider: "antigravity", id: "gemini-4-neon", api: "antigravity-cli" };

const tool = (name: string) => ({
  name,
  description: `Does what ${name} does, at some length so that it weighs something.`,
  parameters: { type: "object", properties: { path: { type: "string" } } },
});

const AGENTS_MD = `<agents_md>\n${"Keep changes small. ".repeat(40)}\n</agents_md>`;

const started = (said: ReadonlyArray<Message> = []): TranscriptContext =>
  normalizeContext({
    messages: [
      {
        role: "system",
        content: "",
        sections: {
          preamble: "You are a cloud agent. ".repeat(100),
          skills: `<skills>\n${"- pdf: for PDF files. ".repeat(20)}\n</skills>`,
          project: `<project>\nYour project is the repository acme/site.\n\nIts AGENTS.md, as it was when you started:\n${AGENTS_MD}\n</project>`,
          "owner-instructions": `<owner-instructions>\n${"Write plain English. ".repeat(30)}\n</owner-instructions>`,
          voice: "Spoken aloud.",
        },
        toolsAdded: [tool("bash"), tool("read"), tool("agent_start")],
        timestamp: 1,
      },
      {
        role: "system",
        content: "",
        sections: { voice: null },
        toolsAdded: [tool("gmail__send")],
        toolsRemoved: [{ name: "read" }],
        timestamp: 2,
      },
      { role: "user", content: "Fix the footer of the site, please.", timestamp: 3 },
      ...said,
    ],
  });

it("names each part of a first request by what it is", () => {
  const { parts, counted, pictures } = partsOf(CLAUDE, started());
  expect(counted).toBe("Claude 4.7+ heuristic, with the platform’s own texts as measured");
  expect(pictures).toBe(0);
  expect(parts.map(({ kind, name }) => `${kind}: ${name}`)).toEqual([
    "platform: preamble",
    "skills: skills",
    "project: project",
    "project: AGENTS.md",
    "owner: owner-instructions",
    "tools: bash",
    "tools: agent_start",
    "connection tools: gmail__send",
    "message: first message",
  ]);
  const agentsMd = parts.find(({ name }) => name === "AGENTS.md");
  expect(agentsMd?.chars).toBe(AGENTS_MD.length);
  expect(agentsMd?.tokens).toBe(Math.ceil(AGENTS_MD.length / 2.6));
  const preamble = parts.find(({ name }) => name === "preamble");
  expect(preamble?.tokens).toBe(Math.ceil((preamble?.chars ?? 0) / 3.17));
  expect(parts.find(({ name }) => name === "project")?.chars).toBeLessThan(120);
});

it("counts the same request in each model's own tokens", () => {
  const claude = sumOfParts(partsOf(CLAUDE, started()).parts);
  const codex = partsOf(CODEX, started());
  expect(codex.counted).toBe("OpenAI-Codex heuristic, with the platform’s own texts as measured");
  expect(sumOfParts(codex.parts)).toBeLessThan(claude * 0.75);
});

it("counts pictures in the first message without guessing their tokens", () => {
  const context = started([
    {
      role: "user",
      content: [
        { type: "text", text: "And this one." },
        { type: "image", data: "aaaa", mimeType: "image/png" },
      ],
      timestamp: 4,
    },
  ]);
  const { parts, pictures } = partsOf(CLAUDE, context);
  expect(pictures).toBe(1);
  expect(parts.at(-1)?.chars).toBe("Fix the footer of the site, please.\nAnd this one.".length);
});

it("counts what the Antigravity CLI is given: a note, and the tools under the names it calls them by", () => {
  const context = started();
  const { parts } = partsOf(NEON, context, givenToCli(context));
  expect(parts[0]).toMatchObject({ kind: "platform", name: "note to the CLI" });
  expect(parts.filter(({ kind }) => kind.endsWith("tools")).map(({ name }) => name)).toEqual([
    "mcp_cloud_agent_start",
    "mcp_cloud_gmail__send",
    "mcp_cloud_call_tool",
    "list of tools",
  ]);
  const start = parts.find(({ name }) => name === "mcp_cloud_agent_start");
  expect(start?.tokens).toBe(Math.ceil((start?.chars ?? 0) / 3.6) + 59);
  expect(parts.find(({ name }) => name === "list of tools")?.tokens).toBe(229);
  const preamble = parts.find(({ name }) => name === "preamble");
  expect(preamble?.tokens).toBe(Math.ceil((preamble?.chars ?? 0) / 4.34));
});

it("takes a request for the first only while nothing was answered", () => {
  const answer: Message = { ...fauxAssistantMessage("Done."), timestamp: 5 };
  expect(isFirstRequest(started())).toBe(true);
  expect(
    isFirstRequest(started([{ role: "user", content: "Also the header.", timestamp: 4 }])),
  ).toBe(true);
  expect(isFirstRequest(started([answer]))).toBe(false);
  expect(isFirstRequest(started([{ role: "user", content: RENEWAL, timestamp: 4 }]))).toBe(false);
  expect(
    isFirstRequest({
      messages: [
        {
          role: "user",
          content:
            "The conversation history before this point was compacted into the following summary:\n\n<summary>\nx\n</summary>",
          timestamp: 1,
        },
      ],
    }),
  ).toBe(false);
  expect(isFirstRequest({ messages: [] })).toBe(false);
});

function store() {
  const kv = new Map<string, unknown>();
  return {
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- stands in for SyncKvStorage.
    get: <T>(key: string) => kv.get(key) as T | undefined,
    put: (key: string, value: unknown) => void kv.set(key, value),
  };
}

const usageOf = (input: number, cacheWrite = 0) => ({
  input,
  output: 1,
  cacheRead: 0,
  cacheWrite,
  totalTokens: input + cacheWrite + 1,
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
});

async function asked(
  starts: StartingContexts,
  context: TranscriptContext,
  message: AssistantMessage,
  options: { model?: typeof CLAUDE; cacheRetention?: "none"; sessionId?: string } = {},
) {
  const { model = CLAUDE, ...rest } = options;
  const faux = fauxProvider({
    provider: model.provider,
    api: model.api,
    models: [{ id: model.id }],
  });
  const wrapped = starts.wrap(
    {
      ...faux.provider,
      streamSimple: () => {
        const stream = createAssistantMessageEventStream();
        stream.push({ type: "done", reason: "stop", message });
        return stream;
      },
    },
    model.api === "antigravity-cli" ? givenToCli : undefined,
  );
  await wrapped.streamSimple(faux.getModel(), context, { sessionId: "s", ...rest }).result();
  await Promise.resolve();
}

it("keeps the first request's parts with the provider's count of it, once", async () => {
  const kept: Array<StartingContext> = [];
  const starts = new StartingContexts(store(), (start) => kept.push(start));
  const summary = { ...fauxAssistantMessage("A name"), usage: usageOf(700) };
  await asked(starts, started(), summary, { cacheRetention: "none" });
  expect(starts.start).toBeUndefined();

  const failed = { ...fauxAssistantMessage(""), usage: usageOf(0) };
  await asked(starts, started(), failed);
  expect(starts.start).toBeUndefined();

  const first = { ...fauxAssistantMessage("ok"), usage: usageOf(12, 2000) };
  await asked(starts, started(), first);
  const start = starts.start;
  expect(start?.measured).toBe(2012);
  expect(start?.model).toBe("anthropic/claude-opus-5-6");
  expect(start?.parts.some(({ kind }) => kind === "cli")).toBe(false);
  expect(kept).toEqual([start]);

  await asked(starts, started(), { ...fauxAssistantMessage("ok"), usage: usageOf(9000) });
  expect(starts.start).toEqual(start);
  expect(kept).toHaveLength(1);
});

it("gives the Antigravity CLI what its first request holds beyond our parts", async () => {
  const starts = new StartingContexts(store());
  const request = (prompt: number) => ({ ...usageOf(prompt), cost: usageOf(prompt).cost });
  const message: AssistantMessage = {
    ...fauxAssistantMessage("ok"),
    usage: usageOf(40_000),
    diagnostics: [
      {
        type: "requests",
        timestamp: 1,
        details: { requests: [request(16_000), request(24_000)] },
      },
    ],
  };
  await asked(starts, started(), message, { model: NEON });
  const start = starts.start;
  expect(start?.measured).toBe(16_000);
  const cli = start?.parts.find(({ kind }) => kind === "cli");
  expect(cli?.byDifference).toBe(true);
  expect(sumOfParts(start?.parts ?? [])).toBe(16_000);
  expect(groupsOf(start?.parts ?? []).at(-1)).toMatchObject({ kind: "cli", tokens: cli?.tokens });
});
