import { readFileSync, writeFileSync } from "node:fs";
import { normalizeContext } from "@earendil-works/pi-ai";
import { it } from "vite-plus/test";
import { givenToCli } from "../src/antigravity/provider.ts";
import { parseSurface } from "../src/choices/surface.ts";
import type { ChoiceSurface } from "../src/choices/surface.ts";
import { partsOf } from "../src/context-parts.ts";
import { toolSearch } from "../src/find-tools.ts";
import { Agent, fake, nodeState } from "./node-worker.ts";

/**
 * `npm run context` runs this file: the instructions and tools that every new agent is sent from this checkout, counted
 * for each kind of model as the Worker counts a real agent's first request. `CONTEXT_BEFORE` is the same surface of
 * another commit, counted the same way.
 */
const MODELS = [
  { name: "Claude", provider: "anthropic", id: "claude-opus-5-6", api: "anthropic-messages" },
  { name: "GPT", provider: "openai-codex", id: "gpt-6.3-astra", api: "openai-codex-responses" },
  { name: "Gemini", provider: "antigravity", id: "gemini-4-neon", api: "antigravity-cli" },
] as const;

const NO_CONNECTIONS = { connectors: [], problems: [], tools: [] };
// A surface carries the description of tool_search, with the tools it names, and not its parameters.
const [searchTool] =
  toolSearch(
    () => NO_CONNECTIONS,
    async () => NO_CONNECTIONS,
  ).tools ?? [];

function surfaceHere(): ChoiceSurface {
  const agent = new Agent(
    nodeState("context"),
    fake<Env>({ OWNER: "river", TIME_ZONE: "UTC", API_TOKEN: "none", PORTAL_DOMAIN: "" }),
  );
  return agent.choiceSurface();
}

function counted({ preamble, skills, tools, search }: ChoiceSurface) {
  const context = normalizeContext({
    messages: [
      {
        role: "system",
        content: "",
        sections: { preamble, skills: `<skills>\n${skills}\n</skills>` },
        toolsAdded: [
          ...tools.filter(({ deferred }) => deferred !== true),
          ...(search === undefined || searchTool === undefined
            ? []
            : [{ ...searchTool, description: search }]),
        ],
        timestamp: 0,
      },
    ],
  });
  return MODELS.map(({ name, ...model }) => ({
    name,
    ...partsOf(model, context, model.api === "antigravity-cli" ? givenToCli(context) : {}),
  }));
}

const surfaceTo = process.env["CONTEXT_SURFACE"];
const reportTo = process.env["CONTEXT_REPORT"];
const before = process.env["CONTEXT_BEFORE"];

it.runIf(surfaceTo !== undefined)("writes what this checkout sends every new agent", () => {
  writeFileSync(surfaceTo ?? "", JSON.stringify(surfaceHere()));
});

it.runIf(reportTo !== undefined)("counts what this checkout sends every new agent", () => {
  writeFileSync(
    reportTo ?? "",
    JSON.stringify({
      after: counted(surfaceHere()),
      ...(before !== undefined && {
        before: counted(parseSurface(JSON.parse(readFileSync(before, "utf8")))),
      }),
    }),
  );
});
