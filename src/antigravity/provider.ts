import {
  calculateCost,
  createAssistantMessageEventStream,
  getCurrentSystemPrompt,
  getCurrentTools,
} from "@earendil-works/pi-ai";
import type {
  AssistantMessage,
  AssistantMessageEventStream,
  ImageContent,
  Model,
  Provider,
  SimpleStreamOptions,
  TranscriptContext,
  Usage,
} from "@earendil-works/pi-ai";
import { formatError } from "../parse";
import { BridgeUnreachable } from "./bridge-client";
import type {
  Bridge,
  BridgeEvent,
  BridgeOption,
  CallEvent,
  EndEvent,
  SessionEvent,
  ToolEvent,
  UsageCheck,
} from "./bridge-client";
import {
  answerContent,
  answerText,
  calledTool,
  formatCallId,
  formatPlace,
  forgotten,
  historyText,
  roomBefore,
  wordsOf,
  idOf,
  isOwnAccount,
  loadedBySearch,
  offeredTools,
  parseCallId,
  promptOf,
  shownStep,
  standingOf,
  STEP_TOOL,
} from "./conversation";
import type { ShownCall, Standing } from "./conversation";
import type { BridgeMachine } from "./machine";
import { DEFAULT_CHOICE } from "./models";
import { ANTIGRAVITY, ANTIGRAVITY_SIGN_IN } from "./sign-in";

const NOT_SIGNED_IN =
  "Not signed in to Antigravity. Sign in under Models, then send your message again.";
// The Agent Client Protocol's `auth_required`.
const AUTH_REQUIRED = -32_000;

// agent-default (not a user rule): 2026-12-26 — how long to wait for more steps the CLI takes at the same time.
const TOGETHER_MS = 300;
// agent-default (not a user rule): 2026-12-26 — how long a step that came without its input is waited on for that.
const INPUT_MS = 2000;

export type AntigravityHost = {
  machine: Pick<
    BridgeMachine,
    "bridge" | "opened" | "ended" | "stopTurn" | "signInAgain" | "failed" | "failure"
  >;
  models: () => ReadonlyArray<Model<string>>;
  /** Hears what the CLI offers, which only a session of it says. */
  offered: (options: ReadonlyArray<BridgeOption>) => void;
  /** Why this agent can't use the CLI, if it can't. */
  refusal: () => Promise<"signed-out" | "runner" | undefined>;
  /** What the agent has to be told of its machine. */
  notice: () => string | undefined;
  /** Brings the attached files that a message names to the machine. */
  bring?: (text: string) => Promise<void>;
  /** An image's base64 data, which the conversation may only refer to. */
  dataOf: (image: ImageContent) => Promise<string>;
  /** The CLI has finished a turn, and its machine is still awake. */
  turnEnded?: () => void;
  /** Hears the real context window size reported by `usage_update` for `model`. */
  contextWindow?: (model: string, size: number) => void;
  /** Hears what became of the CLI's session and its count of tokens, to keep. */
  noted?: (note: AntigravityNote) => void;
};

/** One model request of the CLI, as a message keeps it among its `diagnostics`. */
export type RequestUsage = Pick<Usage, "input" | "output" | "cacheRead" | "cacheWrite" | "cost"> & {
  reasoning?: number;
  /** The CLI's session was opened anew before it, which lost its cache. */
  cause?: "restarted" | "instructions" | "tools";
};

/** The diagnostic of a message that holds the model requests it took, as the CLI takes several for some answers. */
export const REQUESTS = "requests";

/** Where in a bridge's events a note comes from: a request that is read again notes nothing twice. */
export type NotePlace = { epoch: string; seq: number };

export type AntigravityNote = { place: NotePlace } & (
  | {
      kind: "session";
      event: Omit<SessionEvent, "type" | "seq" | "turn">;
      /** The request after it, which read what the session had anew, or told it the conversation. */
      first?: RequestUsage;
      model: string;
    }
  | { kind: "checked"; check: UsageCheck; model: string }
  | { kind: "impossible"; why: string; usage: RequestUsage; size: number; model: string }
);

// agent-default (not a user rule): 2026-12-26 — how long after the CLI's turn an abort of the agent's run may show.
const ABORT_MS = 1000;

/** An error that ends the run: asking again would only hear of it again. */
class Final extends Error {
  override readonly name = "Final";
}

const isFinal = (error: unknown): boolean => error instanceof Error && error.name === "Final";

const NO_USAGE: Usage = {
  input: 0,
  output: 0,
  cacheRead: 0,
  cacheWrite: 0,
  totalTokens: 0,
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
};

/** The CLI's count in Pi's terms, where cached tokens are not among the input. */
export function usageOf(given: { [field: string]: number }): Usage {
  const { inputTokens = 0, outputTokens = 0, cachedReadTokens = 0, cachedWriteTokens = 0 } = given;
  const { totalTokens, thoughtTokens } = given;
  const cached = cachedReadTokens + cachedWriteTokens;
  const isCachedInInput =
    totalTokens !== undefined &&
    totalTokens < inputTokens + outputTokens + cached &&
    inputTokens >= cached;
  const input = isCachedInInput ? inputTokens - cached : inputTokens;
  return {
    ...NO_USAGE,
    input,
    output: outputTokens,
    cacheRead: cachedReadTokens,
    cacheWrite: cachedWriteTokens,
    totalTokens: totalTokens ?? input + outputTokens + cached,
    ...(thoughtTokens !== undefined && { reasoning: thoughtTokens }),
  };
}

function addPiUsage(a: Usage | undefined, b: Usage): Usage {
  if (a === undefined) {
    return b;
  }
  const reasoning =
    a.reasoning !== undefined || b.reasoning !== undefined
      ? (a.reasoning ?? 0) + (b.reasoning ?? 0)
      : undefined;
  return {
    ...NO_USAGE,
    input: a.input + b.input,
    output: a.output + b.output,
    cacheRead: a.cacheRead + b.cacheRead,
    cacheWrite: a.cacheWrite + b.cacheWrite,
    totalTokens: a.totalTokens + b.totalTokens,
    ...(reasoning !== undefined && { reasoning }),
  };
}

const causeOf = ({ session, changed }: SessionEvent): RequestUsage["cause"] | undefined => {
  if (session === "told") {
    return undefined;
  }
  if (session === "applied") {
    return changed?.includes("tools") === true ? "tools" : "instructions";
  }
  return "restarted";
};

/** What a stretch of the CLI's turn used: each model request it took, and what else it was told. */
class Stretch {
  readonly #model: Model<string>;
  readonly #host: AntigravityHost;
  readonly #epoch: string;
  #usage: Usage | undefined;
  readonly #requests: Array<RequestUsage> = [];
  #session: { event: SessionEvent; cause: RequestUsage["cause"] } | undefined;
  context: number | undefined;
  size: number | undefined;

  constructor(model: Model<string>, host: AntigravityHost, epoch: string) {
    this.#model = model;
    this.#host = host;
    this.#epoch = epoch;
  }

  #at(seq: number): NotePlace {
    return { epoch: this.#epoch, seq };
  }

  #note(first?: RequestUsage): void {
    if (this.#session === undefined) {
      return;
    }
    const { type: _, seq, turn: _turn, ...event } = this.#session.event;
    this.#host.noted?.({
      place: this.#at(seq),
      kind: "session",
      event,
      ...(first !== undefined && { first }),
      model: this.#model.id,
    });
    this.#session = undefined;
  }

  opened(event: SessionEvent): void {
    this.#note();
    this.#session = { event, cause: causeOf(event) };
  }

  used(given: { [field: string]: number }, isRequest: boolean, seq: number): void {
    const usage = usageOf(given);
    this.#usage = addPiUsage(this.#usage, usage);
    if (!isRequest) {
      return;
    }
    const priced = { ...usage, cost: { ...usage.cost } };
    calculateCost(this.#model, priced);
    const { input, output, cacheRead, cacheWrite, reasoning, cost } = priced;
    const cause = this.#session?.cause;
    const request: RequestUsage = {
      input,
      output,
      cacheRead,
      cacheWrite,
      cost,
      ...(reasoning !== undefined && { reasoning }),
      ...(cause !== undefined && { cause }),
    };
    this.#requests.push(request);
    this.#note(request);
    const size = this.size ?? this.#model.contextWindow;
    const read = input + cacheRead + cacheWrite;
    if (read > size) {
      this.#host.noted?.({
        place: this.#at(seq),
        kind: "impossible",
        why: `one request read ${read} tokens, more than the ${size} of the context window`,
        usage: request,
        size,
        model: this.#model.id,
      });
    }
  }

  /** Puts what the stretch used on the message that ends it. */
  apply(message: AssistantMessage): void {
    this.#note();
    if (this.#usage === undefined && this.context === undefined) {
      return;
    }
    const base = this.#usage ?? { ...NO_USAGE };
    const totalTokens =
      this.context !== undefined && this.context > 0
        ? this.context
        : base.totalTokens || base.input + base.output + base.cacheRead + base.cacheWrite;
    message.usage = { ...base, cost: { ...base.cost }, totalTokens };
    calculateCost(this.#model, message.usage);
    if (this.#requests.length > 0) {
      message.diagnostics = [
        ...(message.diagnostics ?? []),
        {
          type: REQUESTS,
          timestamp: Date.now(),
          details: { requests: this.#requests.map((request) => ({ ...request })) },
        },
      ];
    }
  }
}

/** What the CLI is told beside its own system prompt. */
function instructionsOf(prompt: string): string {
  return `You run inside a cloud agent platform, which gives you what follows. Where it names the tools read, write, edit and bash, use your own tools for files and commands: they work on the same machine. The other tools it names are those of the MCP server "cloud" (exposed as mcp_cloud_<name>); those that tool_search loads are called with its tool call_tool (mcp_cloud_call_tool).

${prompt}`;
}

/** Builds the assistant's message piece by piece. */
class Answer {
  readonly message: AssistantMessage;
  readonly #stream: AssistantMessageEventStream;
  #open: "text" | "thinking" | undefined;

  constructor(stream: AssistantMessageEventStream, model: Model<string>) {
    this.#stream = stream;
    this.message = {
      role: "assistant",
      content: [],
      api: model.api,
      provider: model.provider,
      model: model.id,
      usage: { ...NO_USAGE },
      stopReason: "pending",
      timestamp: Date.now(),
    };
    stream.push({ type: "start", partial: this.message });
  }

  #close(): void {
    const contentIndex = this.message.content.length - 1;
    const last = this.message.content[contentIndex];
    if (this.#open !== undefined && last?.type === "text") {
      this.#stream.push({
        type: "text_end",
        contentIndex,
        content: last.text,
        partial: this.message,
      });
    } else if (this.#open !== undefined && last?.type === "thinking") {
      this.#stream.push({
        type: "thinking_end",
        contentIndex,
        content: last.thinking,
        partial: this.message,
      });
    }
    this.#open = undefined;
  }

  say(type: "text" | "thinking", delta: string): void {
    const { content } = this.message;
    if (this.#open !== type) {
      this.#close();
      content.push(type === "text" ? { type, text: "" } : { type, thinking: "" });
      this.#open = type;
      this.#stream.push({
        type: `${type}_start`,
        contentIndex: content.length - 1,
        partial: this.message,
      });
    }
    const contentIndex = content.length - 1;
    const last = content[contentIndex];
    if (last?.type === "text") {
      last.text += delta;
    } else if (last?.type === "thinking") {
      last.thinking += delta;
    }
    this.#stream.push({ type: `${type}_delta`, contentIndex, delta, partial: this.message });
  }

  call(id: string, { name, arguments: given }: ShownCall): void {
    this.#close();
    const toolCall = { type: "toolCall" as const, id, name, arguments: { ...given } };
    this.message.content.push(toolCall);
    const contentIndex = this.message.content.length - 1;
    this.#stream.push({ type: "toolcall_start", contentIndex, partial: this.message });
    this.#stream.push({ type: "toolcall_end", contentIndex, toolCall, partial: this.message });
  }

  done(reason: "stop" | "length" | "toolUse"): void {
    this.#close();
    this.message.stopReason = reason;
    this.#stream.push({ type: "done", reason, message: this.message });
  }

  /** Pi asks again only after an "error" whose text tells of a passing fault, never after an "aborted". */
  fail(reason: "error" | "aborted", text: string): void {
    this.#close();
    this.message.stopReason = reason;
    this.message.errorMessage = text;
    this.#stream.push({ type: "error", reason, error: this.message });
  }
}

/** Reads the bridge's events one at a time. */
class Reader {
  readonly #bridge: Bridge;
  readonly #signal: AbortSignal | undefined;
  #ahead: Array<BridgeEvent> = [];
  /** The last event taken. */
  seq: number;

  constructor(bridge: Bridge, seq: number, signal: AbortSignal | undefined) {
    this.#bridge = bridge;
    this.#signal = signal;
    this.seq = seq;
  }

  /** The next event without taking it, waiting `wait` for it, or as long as `turn` may still have one. */
  async peek(wait: { ms: number } | { turn: string }): Promise<BridgeEvent | undefined> {
    while (this.#ahead.length === 0) {
      if ("ms" in wait) {
        this.#ahead = await this.#bridge.events(this.seq, this.#signal, wait.ms);
        return this.#ahead[0];
      }
      this.#ahead = await this.#bridge.events(this.seq, this.#signal);
      if (this.#ahead.length === 0 && (await this.#bridge.health()).turn !== wait.turn) {
        this.#ahead = await this.#bridge.events(this.seq, this.#signal, 0);
        if (this.#ahead.length === 0) {
          throw new BridgeUnreachable("it no longer knows of this turn");
        }
      }
    }
    return this.#ahead[0];
  }

  take(): void {
    this.seq = this.#ahead.shift()?.seq ?? this.seq;
  }
}

const isWhole = (one: ToolEvent | CallEvent): boolean =>
  one.type === "call" || one.status !== "running" || Object.keys(one.input).length > 0;

/** Takes the steps and calls the CLI makes at the same time, so that none of them waits for another. */
async function takeTogether(
  reader: Reader,
  names: ReadonlySet<string>,
): Promise<Array<ToolEvent | CallEvent>> {
  const taken = new Map<number, ToolEvent | CallEvent>();
  const inputsBy = Date.now() + INPUT_MS;
  for (;;) {
    const ms = [...taken.values()].every(isWhole)
      ? TOGETHER_MS
      : Math.max(TOGETHER_MS, inputsBy - Date.now());
    const event = await reader.peek({ ms });
    if (event === undefined || !["tool", "call", "result"].includes(event.type)) {
      break;
    }
    reader.take();
    if (event.type === "call") {
      taken.set(event.seq, event);
    } else if (event.type === "tool" && (event.seq === event.first || taken.has(event.first))) {
      taken.set(event.first, event);
    }
  }
  return [...taken.values()].filter((one) => one.type === "call" || !isOwnAccount(one, names));
}

function whyEnded({ stop, error, code }: EndEvent): string {
  if (code === AUTH_REQUIRED) {
    return NOT_SIGNED_IN;
  }
  if (stop === "refused") {
    return "The model declined to answer this.";
  }
  return `The Antigravity CLI ended its turn: ${error ?? stop}`;
}

/** Posts what the CLI has not heard yet. Repeating it changes nothing, as each message has its own id. */
async function post(
  bridge: Bridge,
  standing: Standing,
  model: Model<string>,
  context: TranscriptContext,
  options: SimpleStreamOptions | undefined,
  host: AntigravityHost,
) {
  const { place, results, asked, earlier } = standing;
  const tools = getCurrentTools(context.messages);
  const here = place?.epoch === bridge.epoch ? place : undefined;
  const lead: Array<string> = [];
  for (const result of results) {
    const call = parseCallId(result.toolCallId);
    if (call?.kind !== "call") {
      continue;
    }
    const text = answerText(result, tools);
    const content = await answerContent(result, tools, host.dataOf);
    if (
      here === undefined ||
      !(await bridge.postResult(`call-${call.seq}`, text, result.isError, content))
    ) {
      lead.push(`Your call of ${result.toolName} is over now. Its result:\n${text}`);
    }
  }
  const known = here === undefined ? (await bridge.health()).known : undefined;
  const missed = (known && forgotten(standing, known)) ?? standing.missed;
  const level = options?.reasoning ?? "off";
  const effort = model.thinkingLevelMap?.[level];
  const room = roomBefore([...lead, ...asked.map(wordsOf)]);
  const common = {
    tools: offeredTools(tools, loadedBySearch(context.messages)),
    instructions: instructionsOf(getCurrentSystemPrompt(context.messages)),
    history: historyText(earlier, room),
    missed: historyText(missed, room),
    ...(model.id !== DEFAULT_CHOICE && { model: model.id }),
    ...(typeof effort === "string" && { effort }),
  };
  const send = async (id: string, prompt: Parameters<Bridge["postTurn"]>[0]["prompt"]) => {
    const notice = host.notice();
    const about = [...(notice === undefined ? [] : [notice]), ...lead.splice(0)].join("\n\n");
    host.machine.opened(id);
    const posted = await bridge.postTurn(
      {
        ...common,
        id,
        prompt: about === "" ? prompt : [{ type: "text", text: about }, ...prompt],
      },
      options?.signal,
    );
    host.machine.opened(posted.turn);
    return posted;
  };

  /** Has the CLI take up again what `after` cut off. */
  const goOn = (after: string, why: string) =>
    send(`on-${bridge.epoch}-${after}`, [{ type: "text", text: `${why} Go on from there.` }]);

  await host.bring?.(asked.map(wordsOf).join("\n"));
  let first = here?.seq;
  let last: { turn: string; from: number } | undefined;
  for (const message of asked) {
    last = await send(await idOf(message), await promptOf(message, host.dataOf));
    first ??= last.from;
  }
  if (last === undefined && (here === undefined || lead.length > 0)) {
    last = await goOn(
      place === undefined ? "start" : `${place.epoch}-${place.seq}`,
      here === undefined
        ? "The machine you work on was restarted while you worked: check what state your work is in."
        : "You had not finished.",
    );
    first ??= last.from;
  }
  let turn = last?.turn ?? here?.turn;
  if (turn === undefined || first === undefined) {
    throw new Final("There is nothing here for the Antigravity CLI to answer.");
  }
  // Asked again after a failure the chat has shown: the turn is over, and its events would only say so again.
  const shown = host.machine.failure ?? 0;
  for (;;) {
    const over = (await bridge.events(first, options?.signal, 0)).find(
      (event) =>
        event.type === "end" &&
        event.turn === turn &&
        event.seq <= shown &&
        (event.stop === "error" || event.stop === "refused") &&
        event.interrupted !== true,
    );
    if (over === undefined) {
      break;
    }
    last = await goOn(String(over.seq), "Your last turn failed before it was done.");
    ({ turn } = last);
  }
  let seq = first;
  if (last !== undefined) {
    // What a turn that was stopped or failed had left to say is not a part of the next one's answer.
    for (const event of await bridge.events(seq, options?.signal, 0)) {
      if (event.seq <= last.from && event.type === "end" && event.stop !== "end") {
        ({ seq } = event);
      }
    }
  }
  return { turn, seq, goOn, names: new Set(common.tools.map(({ name }) => name)) };
}

async function answer(
  told: Answer,
  model: Model<string>,
  context: TranscriptContext,
  options: SimpleStreamOptions | undefined,
  host: AntigravityHost,
): Promise<void> {
  if (getCurrentTools(context.messages).length === 0) {
    throw new Final("The Antigravity CLI only answers in an agent's own conversation.");
  }
  const refusal = await host.refusal();
  if (refusal !== undefined) {
    throw new Final(
      refusal === "runner"
        ? "The Antigravity CLI only works in an agent's own sandbox, and this agent works on a runner. Choose another model."
        : NOT_SIGNED_IN,
    );
  }
  const bridge = await host.machine.bridge();
  options?.signal?.throwIfAborted();
  const posted = await post(bridge, standingOf(context.messages), model, context, options, host);
  let { turn } = posted;
  const reader = new Reader(bridge, posted.seq, options?.signal);
  const mark = () => {
    told.message.responseId = formatPlace({ epoch: bridge.epoch, turn, seq: reader.seq });
  };
  const stretch = new Stretch(model, host, bridge.epoch);
  const recordSize = (size: number | undefined) => {
    if (size !== undefined && size > 0) {
      stretch.size = size;
      host.contextWindow?.(model.id, size);
    }
  };
  for (let isResumed = false; ;) {
    const event = await reader.peek({ turn });
    if (event === undefined) {
      continue;
    }
    if (event.type === "call" || (event.type === "tool" && event.seq === event.first)) {
      const together = await takeTogether(reader, posted.names);
      if (together.length > 0) {
        for (const one of together) {
          const id = formatCallId({
            epoch: bridge.epoch,
            kind: one.type === "call" ? "call" : "step",
            seq: one.type === "call" ? one.seq : one.first,
            end: reader.seq,
          });
          told.call(id, one.type === "call" ? calledTool(one) : shownStep(one));
        }
        stretch.apply(told.message);
        mark();
        told.done("toolUse");
        return;
      }
      continue;
    }
    reader.take();
    if (event.type === "text" || event.type === "thought") {
      told.say(event.type === "text" ? "text" : "thinking", event.text);
      continue;
    }
    if (event.type === "usage") {
      if (event.used !== undefined && event.used > 0) {
        stretch.context = event.used;
      }
      recordSize(event.size);
      if (event.usage !== undefined) {
        stretch.used(event.usage, event.isRequest, event.seq);
      }
      continue;
    }
    if (event.type === "session") {
      stretch.opened(event);
      continue;
    }
    if (event.type !== "end") {
      continue;
    }
    if (event.used !== undefined && event.used > 0) {
      stretch.context = event.used;
    }
    recordSize(event.size);
    if (event.checked !== undefined) {
      host.noted?.({
        place: { epoch: bridge.epoch, seq: event.seq },
        kind: "checked",
        check: event.checked,
        model: model.id,
      });
    }
    if (event.turn !== turn) {
      continue;
    }
    host.machine.ended();
    host.turnEnded?.();
    if (event.stop === "end" || event.stop === "length") {
      const health = await bridge.health().catch(() => undefined);
      host.offered(health?.options ?? []);
      if (stretch.size === undefined) {
        recordSize(health?.contextWindow);
      }
      stretch.apply(told.message);
      mark();
      told.done(event.stop === "end" ? "stop" : "length");
      return;
    }
    if (!isResumed && (event.interrupted || event.stop === "cancelled")) {
      isResumed = true;
      await scheduler.wait(ABORT_MS);
      options?.signal?.throwIfAborted();
      const why = event.interrupted
        ? "The machine you work on was restarted while you worked: check what state your work is in."
        : "Your turn was stopped from outside, as one of its steps took too long.";
      ({ turn } = await posted.goOn(String(event.seq), why));
      continue;
    }
    stretch.apply(told.message);
    if (event.code === AUTH_REQUIRED) {
      host.machine.signInAgain();
    }
    host.machine.failed(event.seq);
    throw new Final(whyEnded(event));
  }
}

function stream(
  model: Model<string>,
  context: TranscriptContext,
  options: SimpleStreamOptions | undefined,
  host: AntigravityHost,
): AssistantMessageEventStream {
  const events = createAssistantMessageEventStream();
  const told = new Answer(events, model);
  void answer(told, model, context, options, host).catch(async (error: unknown) => {
    if (options?.signal?.aborted === true) {
      await host.machine.stopTurn();
      told.fail("aborted", "Stopped");
      return;
    }
    told.fail(isFinal(error) ? "aborted" : "error", formatError(error));
  });
  return events;
}

/**
 * The Antigravity CLI as a model of Pi: each request gives the next stretch of the CLI's own turn, up to the next tool
 * it runs, read from the bridge on the agent's machine (docs/antigravity/README.md).
 */
export function antigravityProvider(host: AntigravityHost): Provider {
  return {
    id: ANTIGRAVITY,
    name: ANTIGRAVITY_SIGN_IN.name,
    auth: {
      // The CLI signs in by itself, with files only its machine gets.
      apiKey: { name: ANTIGRAVITY_SIGN_IN.name, resolve: async () => ({ auth: {} }) },
    },
    getModels: () => host.models(),
    stream: (model, context, options) =>
      stream(model, context, { ...(options?.signal && { signal: options.signal }) }, host),
    streamSimple: (model, context, options) => stream(model, context, options, host),
  };
}

/** `provider`, which is not told of the tool that only shows the Antigravity CLI's steps. */
export function providerWithoutSteps(provider: Provider): Provider {
  return {
    ...provider,
    streamSimple: (model, context, options) =>
      provider.streamSimple(
        model,
        {
          ...context,
          messages: context.messages.map((message) => {
            if (message.role !== "system") {
              return message;
            }
            const { toolsAdded, toolsRemoved } = message;
            return {
              ...message,
              ...(toolsAdded && {
                toolsAdded: toolsAdded.filter(({ name }) => name !== STEP_TOOL),
              }),
              ...(toolsRemoved && {
                toolsRemoved: toolsRemoved.filter(({ name }) => name !== STEP_TOOL),
              }),
            };
          }),
        },
        options,
      ),
  };
}
