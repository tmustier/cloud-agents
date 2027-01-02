import { shortened } from "../clip.ts";
import type {
  AssistantMessage,
  ImageContent,
  Message,
  TextContent,
  Tool,
  ToolResultMessage,
  UserMessage,
} from "@earendil-works/pi-ai";
import type { JsonObject } from "@earendil-works/pi-durable";
import type { JsonValue } from "../parse";
import { isJsonObject } from "../parse";
import type { CallEvent, Known, PromptBlock, ResultBlock, ToolEvent } from "./bridge-client";
import { ANTIGRAVITY } from "./sign-in";
import { answerRoom, bytesOf, headBytes } from "../answer-room.ts";

/** The bridge's name for our tools' server (`MCP_SERVER` in bridge.mjs). */
const SERVER = "cloud";

/** Shows a step the CLI took itself that none of the agent's own tools stands for. */
export const STEP_TOOL = "antigravity";

/** Calls a tool that `tool_search` loaded: the CLI reads the list of tools once, when its session starts. */
export const CALL_TOOL = "call_tool";

/** What the CLI has tools of its own for, or can't be shown. */
const NOT_OFFERED: ReadonlySet<string> = new Set([
  "bash",
  "read",
  "edit",
  "write",
  "view_image",
  STEP_TOOL,
]);

/** Where in the bridge's events a message of the CLI ends, kept as the message's `responseId`. */
export type Place = { epoch: string; turn: string; seq: number };

export function formatPlace({ epoch, turn, seq }: Place): string {
  return `${epoch}/${seq}/${turn}`;
}

export function parsePlace(text: string | undefined): Place | undefined {
  const [, epoch, seq, turn] = /^([0-9a-f]+)\/(\d+)\/(.+)$/.exec(text ?? "") ?? [];
  return epoch === undefined || turn === undefined ? undefined : { epoch, turn, seq: Number(seq) };
}

/** What a tool call of the CLI stands for: the event it came with, and that its message ends at. */
export type CallPlace = { epoch: string; kind: "step" | "call"; seq: number; end: number };

export function formatCallId({ epoch, kind, seq, end }: CallPlace): string {
  return `agy-${epoch}-${kind}-${seq}-${end}`;
}

export function parseCallId(id: string): CallPlace | undefined {
  const [, epoch, kind, seq, end] = /^agy-([0-9a-f]+)-(step|call)-(\d+)-(\d+)$/.exec(id) ?? [];
  return epoch === undefined
    ? undefined
    : { epoch, kind: kind === "step" ? "step" : "call", seq: Number(seq), end: Number(end) };
}

// How Pi starts the message that stands for what a compaction left out.
export const SUMMARY = "The conversation history before this point was compacted into";

const textOf = (content: string | ReadonlyArray<TextContent | ImageContent>): string =>
  typeof content === "string"
    ? content
    : content.map((part) => (part.type === "text" ? part.text : "[image]")).join("\n");

const isSummary = (message: UserMessage): boolean => textOf(message.content).startsWith(SUMMARY);

export type Standing = {
  /** Where the CLI's last message ends; none before its first. */
  place: Place | undefined;
  /** What became of the calls in that message. */
  results: Array<ToolResultMessage>;
  /** What other models did since. */
  missed: Array<Message>;
  /** The messages to answer. */
  asked: Array<UserMessage>;
  /** All that was said before those. */
  earlier: Array<Message>;
};

const isOwn = (message: Message): message is AssistantMessage =>
  message.role === "assistant" && message.provider === ANTIGRAVITY;

/** How the conversation stands for the CLI, whose session remembers its own part of it. */
export function standingOf(transcript: ReadonlyArray<Message>): Standing {
  const messages = transcript.filter(({ role }) => role !== "system");
  const lastAnswer = messages.findLastIndex(({ role }) => role === "assistant");
  const lastOwn = messages.findLastIndex(isOwn);
  const own = messages[lastOwn];
  const asked = messages
    .slice(lastAnswer + 1)
    .flatMap((message) => (message.role === "user" && !isSummary(message) ? [message] : []));
  const isAsked = (message: Message) => message.role === "user" && asked.includes(message);
  const since = lastOwn === -1 ? [] : messages.slice(lastOwn + 1);
  return {
    place: own !== undefined && isOwn(own) ? parsePlace(own.responseId) : undefined,
    results:
      lastOwn === lastAnswer
        ? since.flatMap((message) => (message.role === "toolResult" ? [message] : []))
        : [],
    missed: lastOwn === lastAnswer ? [] : since.filter((message) => !isAsked(message)),
    asked,
    earlier: messages.filter((message) => !isAsked(message)),
  };
}

/**
 * What was said after the end of the CLI's memory, which can be older than its last message here: the machine was
 * replaced, and the copy it began with was made before. Undefined when it remembers its last message.
 */
export function forgotten(
  { earlier }: Pick<Standing, "earlier">,
  known: ReadonlyArray<Known>,
): Array<Message> | undefined {
  const places = earlier.map((message) =>
    isOwn(message) ? parsePlace(message.responseId) : undefined,
  );
  const last = places.findLastIndex((place) => place !== undefined);
  const remembered = places.findLastIndex(
    (place) =>
      place !== undefined &&
      known.some(({ epoch, seq }) => epoch === place.epoch && place.seq <= seq),
  );
  return last === remembered ? undefined : earlier.slice(remembered + 1);
}

// The CLI (seen in 1.6.5) keeps the first 192,000 bytes of a user message, all its blocks and its own notes on it
// together, and drops the end: of a new session's first message, that is what it was to answer.
const MOST_PROMPT_BYTES = 185_000;
// agent-default (not a user rule): 2026-12-26 — how much of one tool call and of its result that has.
const MOST_CALL_CHARS = 500;

function told(message: Message): string {
  switch (message.role) {
    case "user":
      return isSummary(message)
        ? textOf(message.content)
        : `Message to you:\n${textOf(message.content)}`;
    case "assistant":
      return message.content
        .flatMap((part) => {
          if (part.type === "text") {
            return part.text.trim() === "" ? [] : [`You:\n${part.text}`];
          }
          return part.type === "toolCall"
            ? [
                `You used ${part.name}: ${shortened(JSON.stringify(part.arguments), MOST_CALL_CHARS)}`,
              ]
            : [];
        })
        .join("\n\n");
    case "toolResult":
      return `${message.isError ? "It failed" : "It gave"}: ${shortened(resultText(message), MOST_CALL_CHARS)}`;
    default:
      return "";
  }
}

/** How many bytes of history the CLI takes in front of `texts`. */
export const roomBefore = (texts: ReadonlyArray<string>): number =>
  Math.max(
    0,
    texts.reduce((room, text) => room - bytesOf(text), MOST_PROMPT_BYTES),
  );

/** The conversation as text, without its beginning when all of it is longer than `most` bytes. */
export function historyText(messages: ReadonlyArray<Message>, most = MOST_PROMPT_BYTES): string {
  const pieces: Array<string> = [];
  let size = 0;
  for (const message of [...messages].reverse()) {
    const text = told(message);
    if (text === "") {
      continue;
    }
    size += bytesOf(text) + "\n\n".length;
    if (size > most) {
      const part = Buffer.from(text)
        .subarray(0, most)
        .toString()
        .replace(/\uFFFD$/, "");
      pieces.push(pieces.length === 0 ? `${part}…` : "(What was said before is left out here.)");
      break;
    }
    pieces.push(text);
  }
  return pieces.reverse().join("\n\n");
}

/** The words of `message`, which count towards what the CLI takes at once. */
export const wordsOf = (message: UserMessage): string => textOf(message.content);

/** Names a message the same whenever it is asked for again. */
export async function idOf(message: UserMessage): Promise<string> {
  const bytes = new TextEncoder().encode(textOf(message.content));
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return `m-${message.timestamp}-${Buffer.from(digest).toString("hex").slice(0, 12)}`;
}

export async function promptOf(
  message: UserMessage,
  dataOf: (image: ImageContent) => Promise<string>,
): Promise<Array<PromptBlock>> {
  return typeof message.content === "string"
    ? [{ type: "text", text: message.content }]
    : Promise.all(
        message.content.map(async (part): Promise<PromptBlock> => {
          if (part.type === "text") {
            return { type: "text", text: part.text };
          }
          if (part.mimeType.startsWith("audio/")) {
            return {
              type: "text",
              text: "[Audio omitted: this model does not accept inline audio.]",
            };
          }
          return { type: "image", data: await dataOf(part), mimeType: part.mimeType };
        }),
      );
}

function resultText(result: ToolResultMessage): string {
  return textOf(result.content);
}

const schemaLine = ({ name, parameters }: Pick<Tool, "name" | "parameters">): string =>
  `${name}: ${JSON.stringify(parameters)}`;

const SCHEMAS_INTRO = `Call them with ${CALL_TOOL}. Their arguments, as JSON Schema:`;

/** What one loaded tool adds to a search's answer on Antigravity, in bytes: its line in the list and its arguments. */
export const loadedBytes = (tool: Pick<Tool, "name" | "parameters">, line: string): number =>
  bytesOf(line) + bytesOf(schemaLine(tool)) + 2;

const isVendorKey = (key: string): boolean =>
  key.startsWith("x-") || key === "$schema" || key === "title" || key === "examples";

/** Keys whose value names what it holds, such as the arguments in `properties`, instead of saying something of it. */
const NAMING_KEYS = new Set(["properties", "patternProperties", "$defs", "definitions"]);

const isList = (value: JsonValue): value is ReadonlyArray<JsonValue> => Array.isArray(value);

function plainerValue(value: JsonValue, chars: number): JsonValue {
  return isList(value)
    ? value.map((item) => plainerValue(item, chars))
    : isJsonObject(value)
      ? plainer(value, chars)
      : value;
}

/** `schema` without keys that only vendors read, and with each description cut to `chars`. */
function plainer(
  schema: { readonly [key: string]: JsonValue },
  chars: number,
): { readonly [key: string]: JsonValue } {
  return Object.fromEntries(
    Object.entries(schema).flatMap(([key, value]): Array<[string, JsonValue]> => {
      if (isVendorKey(key) || (key === "description" && chars === 0)) {
        return [];
      }
      if (key === "description" && typeof value === "string") {
        return [[key, shortened(value, chars)]];
      }
      if (NAMING_KEYS.has(key) && isJsonObject(value)) {
        return [
          [
            key,
            Object.fromEntries(
              Object.entries(value).map(([name, inner]) => [name, plainerValue(inner, chars)]),
            ),
          ],
        ];
      }
      return [[key, plainerValue(value, chars)]];
    }),
  );
}

// agent-default (not a user rule): 2027-01-02 — how much of each description is kept when loaded tools' arguments don't fit whole.
const DESCRIPTION_CHARS = [Infinity, 300, 100, 0];

/** The arguments of `tools`, as much of them as fits in `bytes`: whole, else with shorter descriptions. */
function schemasWithin(tools: ReadonlyArray<Tool>, bytes: number): string {
  const lines = (chars: number) => [
    SCHEMAS_INTRO,
    ...tools.map((tool) =>
      schemaLine({
        name: tool.name,
        parameters:
          chars === Infinity || !isJsonObject(tool.parameters)
            ? tool.parameters
            : plainer(tool.parameters, chars),
      }),
    ),
  ];
  const fitting = DESCRIPTION_CHARS.map((chars) => lines(chars).join("\n")).find(
    (text) => bytesOf(text) <= bytes,
  );
  if (fitting !== undefined) {
    return fitting;
  }
  const [intro, ...each] = lines(0);
  return [
    intro,
    ...each.map((line) =>
      bytesOf(line) <= bytes / Math.max(1, each.length)
        ? line
        : `${headBytes(line, Math.floor(bytes / Math.max(1, each.length)) - 60)}… (cut: too long for one answer)`,
    ),
  ].join("\n");
}

function toolSearchAddon(
  result: ToolResultMessage,
  tools: ReadonlyArray<Tool>,
  text: string,
): string | undefined {
  const details: unknown = result.details;
  const loaded: unknown = isJsonObject(details) ? details["loaded"] : undefined;
  if (result.toolName !== "tool_search" || !Array.isArray(loaded)) {
    return undefined;
  }
  const found = tools.filter(({ name }) => loaded.includes(name));
  return found.length === 0
    ? undefined
    : schemasWithin(found, answerRoom(ANTIGRAVITY).bytes - bytesOf(text) - 1);
}

/** A result as the CLI gets it: with how to call what a search loaded, as its list of tools stays as it was. */
export function answerText(result: ToolResultMessage, tools: ReadonlyArray<Tool>): string {
  const text = resultText(result);
  const addon = toolSearchAddon(result, tools, text);
  return addon === undefined ? text : `${text}\n${addon}`;
}

/** Structured MCP content blocks for a tool result when it contains images; undefined for plain text results. */
export async function answerContent(
  result: ToolResultMessage,
  tools: ReadonlyArray<Tool>,
  dataOf: (image: ImageContent) => Promise<string>,
): Promise<Array<ResultBlock> | undefined> {
  const hasImage = result.content.some(
    (part) => part.type === "image" && !part.mimeType.startsWith("audio/"),
  );
  if (!hasImage) {
    return undefined;
  }
  const blocks: Array<ResultBlock> = await Promise.all(
    result.content.map(async (part): Promise<ResultBlock> => {
      if (part.type === "text") {
        return { type: "text", text: part.text };
      }
      if (part.mimeType.startsWith("audio/")) {
        return {
          type: "text",
          text: "[Audio omitted: this model does not accept inline audio.]",
        };
      }
      return { type: "image", data: await dataOf(part), mimeType: part.mimeType };
    }),
  );
  const addon = toolSearchAddon(result, tools, resultText(result));
  if (addon !== undefined) {
    blocks.push({ type: "text", text: addon });
  }
  return blocks;
}

/** The tools the CLI is given beside its own. */
/** The tools that `tool_search` loaded in `messages`, which the CLI calls with `call_tool`. */
export function loadedBySearch(messages: ReadonlyArray<Message>): Set<string> {
  const loaded = new Set<string>();
  for (const message of messages) {
    const details: unknown = message.role === "toolResult" ? message.details : undefined;
    const names: unknown = isJsonObject(details) ? details["loaded"] : undefined;
    if (
      message.role === "toolResult" &&
      message.toolName === "tool_search" &&
      Array.isArray(names)
    ) {
      for (const name of names) {
        if (typeof name === "string") {
          loaded.add(name);
        }
      }
    }
  }
  return loaded;
}

/**
 * The tools the CLI's session is given. Those `tool_search` loaded are left out: it calls them with `call_tool`, as a
 * session can't be given more without reading all of the conversation anew.
 */
export function offeredTools(
  tools: ReadonlyArray<Tool>,
  loaded: ReadonlySet<string> = new Set(),
): Array<{ name: string; description: string; inputSchema: object }> {
  return [
    ...tools.flatMap(({ name, description, parameters }) =>
      NOT_OFFERED.has(name) || loaded.has(name)
        ? []
        : [{ name, description: description || name, inputSchema: parameters }],
    ),
    {
      name: CALL_TOOL,
      description:
        "Calls a tool that tool_search loaded, by its name and with the arguments its schema there asks for.",
      inputSchema: {
        type: "object",
        properties: {
          name: { type: "string", description: "The tool's name, as tool_search gave it." },
          arguments: { type: "object", description: "The tool's arguments." },
        },
        required: ["name"],
      },
    },
  ];
}

export type ShownCall = { name: string; arguments: JsonObject };

/** Which tool a call from the CLI is for, and with what. */
export function calledTool(call: CallEvent): ShownCall {
  const { name, arguments: given } = call.arguments;
  if (call.name !== CALL_TOOL || typeof name !== "string") {
    return { name: call.name, arguments: call.arguments };
  }
  return { name, arguments: isJsonObject(given) ? given : {} };
}

/** Whether a step is the CLI's own account of a call to one of our tools, which shows as that call already. */
export function isOwnAccount(step: ToolEvent, names: ReadonlySet<string>): boolean {
  const given = Object.values(step.input).filter((value) => typeof value === "string");
  if (given.includes(SERVER) && given.some((value) => names.has(value))) {
    return true;
  }
  return (
    step.title.split(/[^A-Za-z0-9]+/).includes(SERVER) &&
    [...names].some((name) => step.title.includes(name))
  );
}

const COMMANDS = ["command", "CommandLine", "commandLine", "cmd"];
const PATHS = [
  "Path",
  "path",
  "file_path",
  "filePath",
  "AbsolutePath",
  "absolutePath",
  "TargetFile",
  "targetFile",
  "file",
];

function firstText(input: JsonObject, names: ReadonlyArray<string>): string | undefined {
  return names.map((name) => input[name]).find((value) => typeof value === "string");
}

const WRITE_KEYS = ["Content", "content"];
const EDIT_KEYS = ["Target", "Edits", "edits", "Replacement", "oldText", "old_string"];

/** A step of the CLI as a call of the tool of ours that does the same, or else of `STEP_TOOL`. */
export function shownStep(step: ToolEvent): ShownCall {
  const command = firstText(step.input, COMMANDS);
  if (step.kind === "execute" && command !== undefined) {
    const doing = firstText(step.input, ["toolSummary"]);
    return { name: "bash", arguments: { command, ...(doing !== undefined && { doing }) } };
  }
  const path = firstText(step.input, PATHS);
  if (step.kind === "read" && path !== undefined) {
    return { name: "read", arguments: { path } };
  }
  if (step.kind === "edit" && path !== undefined) {
    const content = firstText(step.input, WRITE_KEYS);
    return content !== undefined && EDIT_KEYS.every((key) => step.input[key] === undefined)
      ? { name: "write", arguments: { path, content } }
      : { name: "edit", arguments: { path, edits: [] } };
  }
  return { name: STEP_TOOL, arguments: { title: step.title || step.kind, ...step.input } };
}
