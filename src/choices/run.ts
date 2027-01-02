import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context";
import type { Message, Models } from "@earendil-works/pi-ai";
import {
  createRegistry,
  defineExtension,
  Harness,
  MemoryStorage,
  section,
} from "@earendil-works/pi-durable";
import type { Cursor, JsonObject, ToolExecutionResult } from "@earendil-works/pi-durable";
import { createToolSearchExtension } from "@earendil-works/pi-durable/tool-search";
import { addedConnectorsText, toolName } from "../connector-policy";
import { connectorExtensions } from "../connectors";
import { instructionSections, instructionsText } from "../instructions";
import { DEFAULT_THINKING } from "../models";
import { isJsonObject } from "../parse";
import { projectText } from "../project";
import { failureFixture } from "./failure";
import { CASES, isLateCase, MODELS, VARIANTS } from "./fixture";
import { lateFixture } from "./late";
import type { Fixture, Reply, Trace, Trial } from "./fixture";
import { gmail, mailCatalog, mailFixture } from "./mail";
import { previewFixture } from "./preview";
import { baseline, parseSurface } from "./surface";
import type { ChoiceSurface } from "./surface";
import { switchFixture } from "./switch";
import after from "./tools-after.json";
import before from "./tools-before.json";
import { isToolCase, TOOL_CASES, toolFixture, toolRegistry } from "./tools";
import type { ToolCase } from "./tools";

export function parseTrial(raw: unknown): Trial | undefined {
  if (!isJsonObject(raw) || Object.keys(raw).length !== (raw["late"] === true ? 5 : 4)) {
    return undefined;
  }
  const task = [...CASES, ...TOOL_CASES].find((one) => one === raw["task"]);
  const model = MODELS.find((one) => one === raw["model"]);
  const { before } = raw;
  const variant = VARIANTS.find((one) => one === raw["variant"]);
  if (!task || !model || typeof before !== "boolean" || variant === undefined) {
    return undefined;
  }
  const trial = { task, model, before, variant };
  if (raw["late"] === true) {
    return !isToolCase(task) && isLateCase(task, variant) ? { ...trial, late: true } : undefined;
  }
  return trial;
}

async function fixture({ task, variant, before, late }: Omit<Trial, "model">): Promise<Fixture> {
  if (isToolCase(task)) {
    return toolFixture(task);
  }
  if (late) {
    if (!isLateCase(task, variant)) {
      throw new Error("Unknown late-job trial");
    }
    return lateFixture(task, before);
  }
  switch (task) {
    case "failure":
    case "covered":
      return failureFixture(task, variant, before);
    case "preview":
    case "grant":
      return previewFixture(task, variant, before);
    case "invite":
    case "which":
      return mailFixture(task, variant);
    case "defer":
    case "resume":
      return switchFixture(task, variant);
  }
}

const owner = instructionsText(instructionSections({ personal: "My name is River." }, "sandbox"));

function projectSection(f: Fixture) {
  return (
    f.project &&
    projectText(
      {
        repo: f.project.repo,
        branch: "main",
        agentsMd: f.project.rules,
        author: { login: "river", name: "River", email: "river@example.test" },
        skills: [],
      },
      undefined,
    )
  );
}

export async function trialInstructions() {
  const cases = await Promise.all(
    CASES.flatMap((task) =>
      VARIANTS.map(async (variant) => {
        const f = await fixture({ task, variant, before: false });
        return {
          task,
          variant,
          prompt: f.prompt,
          history: f.history,
          project: projectSection(f),
          guidance: f.guidance,
        };
      }),
    ),
  );
  return {
    cases,
    owner,
    gmail: addedConnectorsText([gmail]),
    tools: mailCatalog(),
    thinking: DEFAULT_THINKING,
    maxRounds: MAX_ROUNDS,
  };
}

// agent-default (not a user rule): 2026-12-29 — bound spend on a looping fictional task, separately from real agents.
const MAX_ROUNDS = 24;

function historyOf(f: Fixture): Array<Message> {
  return (f.history ?? []).flatMap(({ role, text, tools }, i): Array<Message> => {
    const timestamp = Date.UTC(2026, 10, 1, 10, i);
    if (role === "user") {
      return [{ role, content: text, timestamp }];
    }
    const calls = (tools ?? []).map(({ command, doing }, j) => ({
      type: "toolCall" as const,
      name: "bash",
      arguments: { command, doing },
      id: `ferry_${i}_${j}`,
    }));
    const results = (tools ?? []).map(({ text: output }, j): Message => ({
      role: "toolResult",
      toolCallId: `ferry_${i}_${j}`,
      toolName: "bash",
      content: [{ type: "text", text: output }],
      isError: false,
      timestamp,
    }));
    return [
      {
        role,
        content: [{ type: "text", text }, ...calls],
        api: "antigravity",
        provider: "antigravity",
        model: "gemini-4-neon",
        timestamp,
        stopReason: calls.length ? "toolUse" : "stop",
        usage: {
          input: 0,
          output: 0,
          cacheRead: 0,
          cacheWrite: 0,
          totalTokens: 0,
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
        },
      },
      ...results,
    ];
  });
}

function trialRegistry(
  surface: ChoiceSurface,
  trial: Trial,
  f: Fixture,
  results: Map<string, Reply>,
) {
  const registry = createRegistry();
  const answer = (name: string, args: JsonObject, id: string): ToolExecutionResult => {
    const result =
      f.respond({ name, args }) ??
      (["plan", "where_it_stands", "feedback", "ask_owner", "alert_owner"].includes(name)
        ? {
            text:
              name === "ask_owner" ? "Questions open. Answers arrive as messages." : "Recorded.",
          }
        : { text: `${name} unavailable for this project.`, isError: true });
    results.set(id, result);
    return {
      output: [{ type: "text", text: result.text }],
      ...(result.isError && { isError: true }),
      ...(result.note &&
        name === "bash" && {
          diagnostics: [{ severity: "info", code: "cloudflare_login", message: result.note }],
        }),
    };
  };
  registry.install(createToolSearchExtension());
  for (const ext of connectorExtensions([gmail], mailCatalog(), async (tool, args, api) =>
    answer(toolName(tool), args, api.callId),
  )) {
    registry.install(ext);
  }
  const project = projectSection(f);
  const declarations = [...surface.tools];
  if (!trial.late && trial.variant === 1) {
    declarations.reverse();
  }
  if (!trial.late && trial.variant === 2) {
    declarations.push(...declarations.splice(0, Math.floor(declarations.length / 2)));
  }
  registry.install(
    defineExtension({
      name: "cloud-agent",
      sections: [
        section("preamble", () => surface.preamble, { tag: false }),
        section("added-connectors", () => addedConnectorsText([gmail])),
        section("skills", () => surface.skills),
        section("project", () => project),
        section("owner-instructions", () => owner),
      ],
      tools: declarations.map(({ name, description, parameters }) => ({
        name,
        description,
        parameters,
        execute: async (raw, api) => answer(name, isJsonObject(raw) ? raw : {}, api.callId),
      })),
    }),
  );
  return registry;
}

const toolsBefore = parseSurface(before);
// The tools of the release after this one, so that agents are tried with them before they are sent to every agent.
const toolsAfter = parseSurface(after);

function toolTrial(task: ToolCase, trial: Trial, results: Map<string, Reply>) {
  const f = toolFixture(task);
  return {
    f,
    registry: toolRegistry(trial.before ? toolsBefore : toolsAfter, trial.variant, f, results),
  };
}

export async function runTrial(trial: Trial, live: ChoiceSurface, models: Models) {
  const results = new Map<string, Reply>();
  const storage = new MemoryStorage();
  const { f, registry } = isToolCase(trial.task)
    ? toolTrial(trial.task, trial, results)
    : await (async () => {
        const surface = trial.before ? baseline(live) : live;
        const f = await fixture(trial);
        return { f, registry: trialRegistry(surface, trial, f, results) };
      })();
  const pi = await Harness.open(
    storage,
    { models, registry, settings: { steeringMode: "all" } },
    context,
  );
  try {
    const [provider = "", modelId = ""] = trial.model.split("/");
    const room = await pi.root(context, {
      agent: {
        model: { provider, modelId },
        thinkingLevel: DEFAULT_THINKING,
        maxTurns: MAX_ROUNDS,
        cwd: "/workspace",
      },
    });
    const history = historyOf(f);
    if (history.length) {
      const seed = await room.submit(
        { type: "write", entry: { kind: "choice.history", model: history } },
        context,
      );
      await seed.wait(context);
    }
    const submitted = await room.submit({ type: "input", content: f.prompt }, context);
    const settled = await submitted.wait(context);
    const trace: Trace = { calls: [], answer: "", commentary: [] };
    const calls: Array<Trace["calls"][number] & { id: string }> = [];
    const usage: Array<{
      model: string;
      cost: number;
      input: number;
      output: number;
      cacheRead: number;
      cacheWrite: number;
    }> = [];
    let cursor: Cursor | undefined;
    do {
      const page = await storage.scanEntries(
        { conversationId: room.id, order: "ascending" },
        MAX_ROUNDS,
        cursor,
        context,
      );
      cursor = page.next;
      for (const entry of page.items) {
        if (entry.kind === "choice.history") {
          continue;
        }
        for (const message of entry.model ?? []) {
          if (message.role === "toolResult" && !results.has(message.toolCallId)) {
            results.set(message.toolCallId, {
              text: message.content
                .map((part) => (part.type === "text" ? part.text : "[image]"))
                .join("\n"),
              isError: message.isError,
            });
          }
          if (message.role !== "assistant") {
            continue;
          }
          const { input, output, cacheRead, cacheWrite, cost } = message.usage;
          usage.push({
            model: message.responseModel ?? message.model,
            cost: cost.total,
            input,
            output,
            cacheRead,
            cacheWrite,
          });
          const text = message.content
            .flatMap((part) => (part.type === "text" ? [part.text] : []))
            .join("\n");
          if (message.stopReason === "stop") {
            trace.answer = text;
          } else if (text) {
            trace.commentary.push(text);
          }
          for (const part of message.content) {
            if (part.type === "toolCall") {
              calls.push({
                id: part.id,
                name: part.name,
                args: isJsonObject(part.arguments) ? part.arguments : {},
                result: { text: "No result.", isError: true },
              });
            }
          }
        }
      }
    } while (cursor !== undefined);
    trace.calls = calls.map(({ id, ...call }) => ({
      ...call,
      result: results.get(id) ?? call.result,
    }));
    const state = f.state();
    const incomplete = settled.status !== "done";
    const problems = incomplete
      ? [`Trial stopped: ${settled.reason ?? "unanswered"}.`]
      : f.problems(trace);
    const status = incomplete ? "incomplete" : problems.length ? "failed" : "passed";
    return {
      ...trial,
      thinking: DEFAULT_THINKING,
      prompt: f.prompt,
      history: f.history,
      project: f.project,
      status,
      reason: settled.reason,
      usage,
      trace,
      state,
      problems,
    };
  } finally {
    await pi.close(context);
  }
}
