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
import type { Shaping } from "../context-parts";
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
import { explained, limitText } from "./failure";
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
  offered: (options: ReadonlyArray<BridgeOption>) => void;
  refusal: () => Promise<"signed-out" | "runner" | undefined>;
  notice: () => string | undefined;
  bring?: (text: string) => Promise<void>;
  dataOf: (image: ImageContent) => Promise<string>;
  turnEnded?: () => void;
  contextWindow?: (model: string, size: number) => void;
  noted?: (note: AntigravityNote) => void;
  limit?: { get: () => ReachedLimit | undefined; put: (limit: ReachedLimit) => void };
};

/** A limit that refused the request `of`, which needn't reach the CLI again before it resets. */
export type ReachedLimit = { request: string; of: string; resetsAt: number };

export type RequestUsage = Pick<Usage, "input" | "output" | "cacheRead" | "cacheWrite" | "cost"> & {
  reasoning?: number;
  cause?: "restarted" | "instructions" | "tools";
};

export const REQUESTS = "requests";

export type NotePlace = { epoch: string; seq: number };

export type AntigravityNote = { place: NotePlace } & (
  | {
      kind: "session";
      event: Omit<SessionEvent, "type" | "seq" | "turn">;
      first?: RequestUsage;
      model: string;
    }
  | { kind: "checked"; check: UsageCheck; model: string }
  | { kind: "impossible"; why: string; usage: RequestUsage; size: number; model: string }
);

// agent-default (not a user rule): 2026-12-26 — how long after the CLI's turn an abort of the agent's run may show.
const ABORT_MS = 1000;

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

export class Stretch {
  readonly #model: Model<string>;
  readonly #host: Pick<AntigravityHost, "noted">;
  readonly #epoch: string;
  #usage: Usage | undefined;
  readonly #requests: Array<RequestUsage> = [];
  #session: { event: SessionEvent; cause: RequestUsage["cause"] } | undefined;
  context: number | undefined;
  size: number | undefined;

  constructor(model: Model<string>, host: Pick<AntigravityHost, "noted">, epoch: string) {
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
    const priced = { ...usage, cost: { ...usage.cost } };
    calculateCost(this.#model, priced);
    const size = this.size ?? this.#model.contextWindow;
    const read = priced.input + priced.cacheRead + priced.cacheWrite;
    if (!isRequest) {
      this.#checkSize(priced, read, size, seq, "one count of usage");
      return;
    }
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
    this.#checkSize(request, read, size, seq, "one request");
  }

  /** What one request, or one count of a bridge that doesn't tell requests apart, read can't pass its context window. */
  #checkSize(usage: RequestUsage, read: number, size: number, seq: number, what: string): void {
    if (read > size) {
      this.#host.noted?.({
        place: this.#at(seq),
        kind: "impossible",
        why: `${what} read ${read} tokens, more than the ${size} of the context window`,
        usage,
        size,
        model: this.#model.id,
      });
    }
  }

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

const TO_THE_CLI = `You run inside a cloud agent platform, which gives you what follows. Where it names the tools read, write, edit and bash, use your own tools for files and commands: they work on the same machine. The other tools it names are those of the MCP server "cloud" (exposed as mcp_cloud_<name>); those that tool_search loads are called with its tool call_tool (mcp_cloud_call_tool).`;

function instructionsOf(prompt: string): string {
  return `${TO_THE_CLI}

${prompt}`;
}

/** What the CLI is given beside the platform's instructions, and the tools as it is offered them. */
export function givenToCli({ messages }: Pick<TranscriptContext, "messages">): Shaping {
  return {
    lead: TO_THE_CLI,
    tools: offeredTools(getCurrentTools(messages), loadedBySearch(messages)).map(
      ({ name, description, inputSchema }) => ({
        name: `mcp_cloud_${name}`,
        description,
        parameters: inputSchema,
      }),
    ),
  };
}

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

  // Pi retries only after an "error" whose text names a transient fault, never after an "aborted".
  fail(reason: "error" | "aborted", text: string): void {
    this.#close();
    this.message.stopReason = reason;
    this.message.errorMessage = text;
    this.#stream.push({ type: "error", reason, error: this.message });
  }
}

class Reader {
  readonly #bridge: Bridge;
  readonly #signal: AbortSignal | undefined;
  #ahead: Array<BridgeEvent> = [];
  seq: number;

  constructor(bridge: Bridge, seq: number, signal: AbortSignal | undefined) {
    this.#bridge = bridge;
    this.#signal = signal;
    this.seq = seq;
  }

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

function requestOf(model: Model<string>, { messages }: TranscriptContext): string {
  return [model.id, messages.length, messages.at(-1)?.timestamp].join(" ");
}

async function refuse(
  of: string,
  resetsAt: number | undefined,
  model: Model<string>,
  options: SimpleStreamOptions | undefined,
): Promise<never> {
  const now = Date.now();
  const left = resetsAt === undefined ? undefined : Math.max(0, Math.ceil((resetsAt - now) / 1000));
  await options?.onResponse?.(
    { status: 429, headers: left === undefined ? {} : { "retry-after": String(left) } },
    model,
  );
  throw new Error(limitText(of, resetsAt, now));
}

function whyEnded({ stop, error }: EndEvent): string {
  if (stop === "refused") {
    return "The model declined to answer this.";
  }
  return `The Antigravity CLI ended its turn: ${error ?? stop}`;
}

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

  const goOn = (after: string, why: string) =>
    send(`on-${bridge.epoch}-${after}`, [{ type: "text", text: `${why} Go on from there.` }]);
  // A session made anew is told what was said before, without the messages that wait for their answer.
  const startOver = async (after: string) => {
    const again = await Promise.all(asked.map((message) => promptOf(message, host.dataOf)));
    const text =
      "Your session was started anew while you worked: check what state your work is in, and go on from there.";
    return send(`over-${bridge.epoch}-${after}`, [{ type: "text", text }, ...again.flat()]);
  };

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
    last =
      over.type === "end" && over.failure?.stuck === true
        ? await startOver(String(over.seq))
        : await goOn(String(over.seq), "Your last turn failed before it was done.");
    ({ turn } = last);
  }
  let seq = first;
  if (last !== undefined) {
    for (const event of await bridge.events(seq, options?.signal, 0)) {
      if (event.seq <= last.from && event.type === "end" && event.stop !== "end") {
        ({ seq } = event);
      }
    }
  }
  return { turn, seq, goOn, startOver, names: new Set(common.tools.map(({ name }) => name)) };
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
  const request = requestOf(model, context);
  const limit = host.limit?.get();
  if (limit?.request === request && limit.resetsAt > Date.now()) {
    return refuse(limit.of, limit.resetsAt, model, options);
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
          told.call(id, one.type === "call" ? calledTool(one) : shownStep(one, posted.names));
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
    if (!isResumed && event.failure?.stuck === true) {
      isResumed = true;
      ({ turn } = await posted.startOver(String(event.seq)));
      continue;
    }
    stretch.apply(told.message);
    host.machine.failed(event.seq);
    const why =
      event.failure === undefined
        ? undefined
        : explained(event.failure, model.id === DEFAULT_CHOICE ? undefined : model.id);
    if (event.code === AUTH_REQUIRED || why?.kind === "signed-out") {
      host.machine.signInAgain();
      throw new Final(NOT_SIGNED_IN);
    }
    if (why?.kind === "limit") {
      const { of, resetsAt } = why;
      if (resetsAt !== undefined) {
        host.limit?.put({ request, of, resetsAt });
      }
      return refuse(of, resetsAt, model, options);
    }
    if (why?.kind === "passing") {
      throw new Error(why.why);
    }
    throw new Final(why?.why ?? whyEnded(event));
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

// docs/antigravity/README.md
export function antigravityProvider(host: AntigravityHost): Provider {
  return {
    id: ANTIGRAVITY,
    name: ANTIGRAVITY_SIGN_IN.name,
    auth: {
      // The Antigravity CLI signs in with its own files, which only its machine has.
      apiKey: { name: ANTIGRAVITY_SIGN_IN.name, resolve: async () => ({ auth: {} }) },
    },
    getModels: () => host.models(),
    stream: (model, context, options) =>
      stream(model, context, { ...(options?.signal && { signal: options.signal }) }, host),
    streamSimple: (model, context, options) => stream(model, context, options, host),
  };
}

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
