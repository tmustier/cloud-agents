import type { JsonValue } from "@earendil-works/chord/json";
import { parseStreamingJson } from "@earendil-works/pi-ai/utils/json-parse";
import type {
  JsonObject,
  LiveState,
  ToolExecutionResult,
  ToolRegistration,
} from "@earendil-works/pi-durable";
import { bytesOf, headBytes, SCRIPT_ROOM } from "./answer-room.ts";
import { shortened } from "./clip.ts";
import { isJsonObject } from "./parse.ts";
import type { ScriptCall } from "./timeline.ts";

/** The tool that runs a script, from pi-durable. */
export const CODEMODE = "codemode";

// agent-default (not a user rule): 2027-01-02 — pi-durable keeps as much of the arguments of a script's finished calls.
const MOST_ARGUMENT = 200;

function wholeText(text: string): string {
  const kept = headBytes(text, SCRIPT_ROOM.bytes);
  return kept === text
    ? text
    : `${kept}\n\n[... ${bytesOf(text) - bytesOf(kept)} bytes omitted ...]`;
}

/** As pi-durable gives an answer to a script: one text as a string, one picture as itself, and more as a list. */
function wholeOutput(output: NonNullable<ToolExecutionResult["output"]>): JsonValue {
  const items = output.map((item): JsonObject =>
    item.type === "text"
      ? { type: item.type, text: wholeText(item.text) }
      : { type: item.type, data: item.data, mimeType: item.mimeType },
  );
  const [only = { type: "text", text: "" }] = items;
  return items.length > 1 ? items : (only["text"] ?? only);
}

/**
 * The tool, whose answers a script gets whole. Pi shows a model the first 50 KB of an answer, and gives a script the
 * same unless the tool says what it has for programs.
 */
export const wholeForScripts = (tool: ToolRegistration): ToolRegistration => ({
  ...tool,
  structuredOutputSchema: { anyOf: [{ type: "string" }, { type: "array" }, { type: "object" }] },
  execute: async (args, api, context) => {
    const result = await tool.execute(args, api, context);
    return "output" in result && result.output !== undefined && result.isError !== true
      ? { ...result, structuredOutput: wholeOutput(result.output) }
      : result;
  },
});

const ENDED = { ok: "done", error: "failed", cancelled: "stopped" } as const;

const isEnding = (status: unknown): status is keyof typeof ENDED =>
  typeof status === "string" && Object.hasOwn(ENDED, status);

function textsOf(args: JsonObject): { [key: string]: string } {
  return Object.fromEntries(
    Object.entries(args).map(([key, value]) => [
      key,
      shortened(typeof value === "string" ? value : JSON.stringify(value), MOST_ARGUMENT),
    ]),
  );
}

/** pi-durable keeps a finished call's arguments as JSON that it cuts at 200 characters. */
function argumentsIn(json: string): JsonObject {
  const isCut = json.endsWith("...");
  const read = parseStreamingJson<unknown>(isCut ? json.slice(0, -3) : json);
  if (!isJsonObject(read)) {
    return {};
  }
  const last = Object.keys(read).at(-1);
  const cut = last === undefined ? undefined : read[last];
  return isCut && last !== undefined && typeof cut === "string"
    ? { ...read, [last]: `${cut}…` }
    : read;
}

export type KeptCall = {
  callId: string;
  name: string;
  arguments: JsonObject;
  status: (typeof ENDED)[keyof typeof ENDED];
  durationMs?: number;
  error?: string;
};

/** An argument of a call that a script's record of it keeps whole, as what it goes by in the thread. */
export function keptArgument(args: unknown, name: string): JsonObject {
  const value = isJsonObject(args) ? args[name] : undefined;
  return typeof value === "string" ? { [name]: value } : {};
}

/** The calls that a script's result lists in its details, by the ids they had as they ran. */
export function keptCallsIn(details: unknown, scriptId: string): Array<KeptCall> {
  const calls = isJsonObject(details) ? details["calls"] : undefined;
  return (Array.isArray(calls) ? calls : []).flatMap((call): Array<KeptCall> => {
    if (!isJsonObject(call) || typeof call["name"] !== "string" || !isEnding(call["status"])) {
      return [];
    }
    const { id, name, args, status, durationMs, error, subject } = call;
    return [
      {
        callId: `${scriptId}/c${String(id)}`,
        name,
        arguments: {
          ...(typeof args === "string" && argumentsIn(args)),
          ...(isJsonObject(subject) && subject),
        },
        status: ENDED[status],
        ...(typeof durationMs === "number" && { durationMs }),
        ...(typeof error === "string" && { error }),
      },
    ];
  });
}

export const scriptCallsIn = (details: unknown, scriptId: string): Array<ScriptCall> =>
  keptCallsIn(details, scriptId).map((call) => ({ ...call, arguments: textsOf(call.arguments) }));

type Nested = NonNullable<LiveState["nestedTools"]>;

/** How pi-durable words the error of a call that ended with its script or its agent's turn. */
const ABORTED = /^Tool \S+ was aborted\b/;

/** What a script's record lists of its calls, for one that was cut off before it wrote that. */
export function stoppedCalls(nested: Nested, scriptId: string) {
  const calls = nested
    .filter(({ parentCallId }) => parentCallId === scriptId)
    .map(({ callId, name, arguments: args, status, summary }) => ({
      id: callId.slice(scriptId.length + 2),
      name,
      args: JSON.stringify(textsOf(args)),
      status:
        status !== "done" || ABORTED.test(summary?.error ?? "")
          ? "cancelled"
          : summary?.isError === true
            ? "error"
            : "ok",
      ...(summary?.durationMs !== undefined && { durationMs: summary.durationMs }),
      ...(summary?.error !== undefined && { error: summary.error }),
    }));
  const counts = new Map<string, number>();
  for (const { name, status } of calls) {
    const ended = { ok: "done", error: "failed", cancelled: "stopped" }[status] ?? status;
    counts.set(`${name} (${ended})`, (counts.get(`${name} (${ended})`) ?? 0) + 1);
  }
  const listed = [...counts].map(([said, count]) => (count === 1 ? said : `${said} ×${count}`));
  return {
    calls,
    text: `Calls it made before it was stopped, which are not undone: ${listed.join(", ")}`,
  };
}

export function liveCallsOf(nested: Nested, scriptId: string): Array<ScriptCall> {
  return nested.flatMap(({ parentCallId, callId, name, arguments: args, status, summary }) => {
    if (parentCallId !== scriptId) {
      return [];
    }
    const call: ScriptCall = {
      callId,
      name,
      arguments: textsOf(args),
      status:
        status === "sleeping" || status === "waiting"
          ? "parked"
          : status === "done" && summary?.isError === true
            ? ABORTED.test(summary.error ?? "")
              ? "stopped"
              : "failed"
            : status,
      ...(summary?.durationMs !== undefined && { durationMs: summary.durationMs }),
      ...(summary?.error !== undefined && { error: summary.error }),
    };
    return [call];
  });
}

/** What a script that runs is at, for the watchdog: its calls that haven't ended, and a size that grows as it goes on. */
export function withScriptCalls<
  Running extends { call: string; output: string; outputSize: number },
>(running: Running, nested: Nested): Running {
  const open = nested.filter(({ status }) => status !== "done");
  const [first] = open;
  return first === undefined
    ? { ...running, outputSize: running.outputSize + nested.length }
    : {
        ...running,
        call: `${running.call}\nIts calls that run now (${nested.length - open.length} have ended):\n${open
          .slice(0, 5)
          .map(({ name, arguments: args }) => `${name} ${shortened(JSON.stringify(args), 300)}`)
          .join("\n")}`,
        output: first.output ?? "",
        outputSize: nested.reduce(
          (sum, { output = "", droppedBytes = 0, status }) =>
            sum + output.length + droppedBytes + (status === "done" ? 2 : 1),
          running.outputSize,
        ),
      };
}
