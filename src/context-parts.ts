import { getCurrentTools } from "@earendil-works/pi-ai";
import type { Api, Message, Model, Tool, TranscriptContext } from "@earendil-works/pi-ai";
import { estimateContext } from "pine-of-glass/dist/pi-contextimate/estimate.js";

export const PART_KINDS = [
  "platform",
  "owner",
  "project",
  "skills",
  "connections",
  "secrets",
  "tools",
  "connection tools",
  "message",
  "cli",
] as const;

export type PartKind = (typeof PART_KINDS)[number];

export type ContextPart = {
  kind: PartKind;
  /** A section of the instructions, a tool, or what else the request held. */
  name: string;
  chars: number;
  tokens: number;
  /** What the provider counted less all other parts, where nothing of the part can be read. */
  byDifference?: true;
};

export type StartingContext = {
  at: number;
  model: string;
  /** How the parts were counted, such as "Claude 4.7+ heuristic". */
  counted: string;
  parts: Array<ContextPart>;
  /** Pictures in the first message, which no part counts. */
  pictures: number;
  /** The provider's own count of the first request: what it read, cached or not. */
  measured?: number;
};

export const ANTIGRAVITY_API = "antigravity-cli";

const KIND_OF_SECTION = new Map<string, PartKind>([
  ["owner-instructions", "owner"],
  ["how-your-owner-decides", "owner"],
  ["project", "project"],
  ["skills", "skills"],
  ["added-connectors", "connections"],
  ["secrets", "secrets"],
]);

const AGENTS_MD = /<agents_md>\n[\s\S]*\n<\/agents_md>/;

/** What the system messages say by now, by section: later ones replace and remove earlier ones. */
function sectionsOf(
  messages: TranscriptContext["messages"],
): Array<{ name: string; text: string }> {
  const shown = new Map<string, string>();
  let written = "";
  for (const message of messages) {
    if (message.role !== "system") {
      continue;
    }
    written += textOf(message.content);
    for (const [name, text] of Object.entries(message.sections ?? {})) {
      if (text === null) {
        shown.delete(name);
      } else {
        shown.set(name, text);
      }
    }
  }
  const sections = [...shown].flatMap(([name, text]) => {
    const agentsMd = name === "project" ? AGENTS_MD.exec(text)?.[0] : undefined;
    return agentsMd === undefined
      ? [{ name, text }]
      : [
          { name, text: text.replace(agentsMd, "") },
          { name: "AGENTS.md", text: agentsMd },
        ];
  });
  return written === "" ? sections : [{ name: "system", text: written }, ...sections];
}

export function textOf(content: Message["content"]): string {
  if (typeof content === "string") {
    return content;
  }
  return content.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("\n");
}

const picturesIn = (content: Message["content"]): number =>
  typeof content === "string" ? 0 : content.filter(({ type }) => type === "image").length;

export type Shaping = {
  /** Instructions written around the sections before they are sent. */
  lead?: string;
  /** The tools as they are offered, when not all are or under other names. */
  tools?: Array<Pick<Tool, "name" | "description" | "parameters">>;
};

/** The CLI hands Gemini our tools as function declarations, so they are counted in that shape. */
const ANTIGRAVITY_SHAPE = { provider: "google", api: "google-generative-ai" };

/** Characters to a token, with the tokens each part of the kind takes besides and those the kind takes once. */
type Measured = { chars: number; each?: number; once?: number };

/**
 * Characters to a token of the platform's own texts, by contextimate's name for the model's family. Its numbers are
 * for what Pi sends; the same tokenizer gives 2.5 to 3.4 characters to a token on Claude depending on the text.
 * agent-default (not a user rule): 2027-01-02 — measured that day:
 * - instructions and skills: each sent alone with `model-call`, less a request without it. The same counts on Claude
 *   Opus 4.8, Opus 5, Fable 5, Haiku 5.5, Opus 5.6 and Fable 5.2, and on GPT-6.3 Astra those of `o200k_base`.
 * - Claude's tools: the 36 tools of 75a6216c against the 22 of 9c775c11, 17,760 characters apart as Anthropic is sent
 *   them, made the same first request 6,268 tokens smaller on Opus 5.6 (scripts/tool-choice.ts).
 * Other text (an owner's instructions, a project's AGENTS.md, a first message) differs from one to the next and keeps
 * contextimate's number.
 */
const MEASURED_HERE = new Map<string, Partial<Record<PartKind, Measured>>>([
  [
    "Claude 4.7+ heuristic",
    { platform: { chars: 3.17 }, skills: { chars: 2.89 }, tools: { chars: 2.83 } },
  ],
  ["OpenAI-Codex heuristic", { platform: { chars: 4.48 }, skills: { chars: 4.53 } }],
  ["OpenAI Responses heuristic", { platform: { chars: 4.48 }, skills: { chars: 4.53 } }],
]);

/**
 * The same for Gemini 4 Neon through the Antigravity CLI 1.6.7.
 * agent-default (not a user rule): 2027-01-02 — measured that day with fresh sessions of the CLI, each asked for one
 * word (docs/starting-context.md): 11,649 tokens with nothing of ours; 4,602 more with 19,969 characters of
 * instructions and skills appended; 565, 5,763 and 9,274 more with 1, 9 and 18 of our tools on an MCP server, whose
 * declarations are 999, 18,024 and 28,761 characters as counted here: 229 tokens for the list, 59 for each tool and
 * one to 3.6 characters; and with both, exactly the sum.
 */
const MEASURED_THROUGH_CLI: Partial<Record<PartKind, Measured>> = {
  platform: { chars: 4.34 },
  skills: { chars: 4.34 },
  tools: { chars: 3.6, each: 59, once: 229 },
};

/** The parts of a request by what they are, each with an estimate of its tokens. */
export function partsOf(
  model: Pick<Model<Api>, "provider" | "id" | "api">,
  { messages }: Pick<TranscriptContext, "messages">,
  shaping: Shaping = {},
): Pick<StartingContext, "counted" | "parts" | "pictures"> {
  const sections = [
    ...(shaping.lead === undefined ? [] : [{ name: "note to the CLI", text: shaping.lead }]),
    ...sectionsOf(messages),
  ];
  const tools = shaping.tools ?? getCurrentTools(messages);
  const said = messages.filter((message) => message.role !== "system");
  const estimate = estimateContext({
    model: model.api === ANTIGRAVITY_API ? { ...ANTIGRAVITY_SHAPE, id: model.id } : model,
    sections: sections.map(({ name, text }) => ({ id: name, text })),
    tools: tools.map(({ name, description, parameters }) => ({
      name,
      description,
      schema: parameters,
    })),
    messages:
      said.length === 0
        ? []
        : [{ id: "first message", text: said.map(({ content }) => textOf(content)).join("\n") }],
  });
  const measured =
    model.api === ANTIGRAVITY_API
      ? MEASURED_THROUGH_CLI
      : MEASURED_HERE.get(estimate.heuristic.label);
  const counted = (part: ContextPart): ContextPart => {
    const found = measured?.[part.kind];
    return found === undefined
      ? part
      : { ...part, tokens: Math.ceil(part.chars / found.chars) + (found.each ?? 0) };
  };
  const listed = measured?.tools?.once;
  return {
    counted:
      measured === undefined
        ? estimate.heuristic.label
        : `${estimate.heuristic.label}, with the platform’s own texts as measured`,
    pictures: said.reduce((sum, { content }) => sum + picturesIn(content), 0),
    parts: [
      ...estimate.sections.map(({ id, chars, tokens }) =>
        counted({
          kind: id === "AGENTS.md" ? "project" : (KIND_OF_SECTION.get(id) ?? "platform"),
          name: id,
          chars,
          tokens,
        }),
      ),
      ...estimate.tools.map(({ name, chars, tokens }) =>
        counted({ kind: name.includes("__") ? "connection tools" : "tools", name, chars, tokens }),
      ),
      ...(listed === undefined || estimate.tools.length === 0
        ? []
        : [{ kind: "tools" as const, name: "list of tools", chars: 0, tokens: listed }]),
      ...estimate.messages.map(({ id, chars, tokens }): ContextPart => ({
        kind: "message",
        name: id,
        chars,
        tokens,
      })),
    ],
  };
}

export const sumOfParts = (parts: ReadonlyArray<Pick<ContextPart, "tokens">>): number =>
  parts.reduce((sum, { tokens }) => sum + tokens, 0);

/**
 * The start with the provider's count of it. The Antigravity CLI sends a system prompt and tools of its own that
 * nothing here can read, so what the count holds beyond our parts is its part.
 */
export function measuredStart(
  start: StartingContext,
  measured: number,
  isCli: boolean,
): StartingContext {
  const ours = start.parts.filter(({ kind }) => kind !== "cli");
  const rest = measured - sumOfParts(ours);
  return {
    ...start,
    measured,
    parts:
      isCli && rest > 0
        ? [
            ...ours,
            { kind: "cli", name: "Antigravity CLI", chars: 0, tokens: rest, byDifference: true },
          ]
        : ours,
  };
}

/** The parts by kind, in the order a request holds them, the largest of each kind first. */
export type PartGroup = { kind: PartKind; parts: ReadonlyArray<ContextPart>; tokens: number };

export function groupsOf(parts: ReadonlyArray<ContextPart>): Array<PartGroup> {
  return PART_KINDS.flatMap((kind) => {
    const own = parts.filter((part) => part.kind === kind);
    return own.length === 0
      ? []
      : [
          {
            kind,
            parts: own.toSorted((a, b) => b.tokens - a.tokens),
            tokens: sumOfParts(own),
          },
        ];
  });
}
