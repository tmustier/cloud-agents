import { createHash } from "node:crypto";
import { getCurrentTools } from "@earendil-works/pi-ai";
import type {
  Api,
  AssistantMessage,
  Model,
  Provider,
  TranscriptContext,
} from "@earendil-works/pi-ai";
import { isAskedInChat, isSummaryRequest } from "./brief-summaries.ts";
import { NOTHING_MISSED, sumOfMisses } from "./cache-misses.ts";
import type { MissCause, Missed, MissesByModel, Warmth } from "./cache-misses.ts";
import { LASTS_MS } from "./keep-warm.ts";
import { leftOutIn } from "./images.ts";
import { formatError } from "./parse.ts";

const digestOf = (value: unknown): string =>
  createHash("sha256").update(JSON.stringify(value)).digest("base64");

const MINUTE_MS = 60_000;

/**
 * How long a provider keeps what it was sent, at least: an hour at Anthropic, which `cachedForAnHour` asks for, and 30
 * minutes at OpenAI.
 * agent-default (not a user rule): 2027-01-01 — 5 minutes for the others, which don't all say.
 */
function keptForMs(provider: string): number {
  switch (provider) {
    case "anthropic":
      return 60 * MINUTE_MS;
    case "openai":
    case "openai-codex":
    case "azure":
      return 30 * MINUTE_MS;
    default:
      return 5 * MINUTE_MS;
  }
}

// agent-default (not a user rule): 2027-01-01 — providers cache in steps, so up to this much of a request is always read anew.
const LEAST_TOKENS = 2000;
const LEAST_SHARE = 0.05;

/** What tells whether, and why, the next request can't use the cache of this one. */
export type Sent = {
  session: string;
  at: number;
  provider: string;
  /** With its thinking level, as Anthropic's cache holds for one only. */
  model: string;
  /** When the first message after the instructions was written: a summary's, once there is one. */
  start: number | undefined;
  pictures: number;
  instructions: string;
  tools: string;
};

/** `restedAt`: when the agent last asked by itself, once its cache was renewed since. */
export type Answered = Sent & { prompt: number; restedAt?: number };

/** All that a request to keep a cache warm adds to the chat. Nobody reads the answer. */
export const RENEWAL =
  "[This message is from the platform and keeps the cache warm. Answer with a dot.]";

const isRenewal = ({ messages }: Pick<TranscriptContext, "messages">): boolean =>
  messages.at(-1)?.role === "user" && messages.at(-1)?.content === RENEWAL;

export function causeOf(before: Sent, now: Sent): MissCause {
  if (now.start !== before.start) {
    return "compaction";
  }
  if (now.model !== before.model) {
    return "model";
  }
  if (now.pictures > before.pictures) {
    return "pictures";
  }
  if (now.at - before.at > keptForMs(now.provider)) {
    return "expired";
  }
  if (now.tools !== before.tools) {
    return "tools";
  }
  return now.instructions === before.instructions ? "other" : "instructions";
}

type Used = Pick<AssistantMessage["usage"], "input" | "cacheRead" | "cacheWrite" | "cost">;

const promptOf = ({ input, cacheRead, cacheWrite }: Used): number => input + cacheRead + cacheWrite;

/** What of the `before` tokens of the request before was read again; undefined when next to nothing was. */
export function missedOf(
  before: number,
  usage: Used,
  price: Pick<Model<Api>["cost"], "cacheRead">,
): Missed | undefined {
  const prompt = promptOf(usage);
  const tokens = Math.min(before, prompt) - usage.cacheRead;
  if (tokens <= LEAST_TOKENS || tokens <= prompt * LEAST_SHARE) {
    return undefined;
  }
  const paid = (usage.cost.input + usage.cost.cacheWrite) / (usage.input + usage.cacheWrite);
  const cached =
    usage.cacheRead > 0 ? usage.cost.cacheRead / usage.cacheRead : price.cacheRead / 1_000_000;
  return { times: 1, tokens, cost: Math.max(0, tokens * (paid - cached)) };
}

function sentOf(
  { provider, id }: Model<Api>,
  { messages }: Pick<TranscriptContext, "messages">,
  session: string,
  thinking: string | undefined,
  at: number,
): Sent {
  const instructions: Array<unknown> = [];
  for (const message of messages) {
    if (message.role === "system") {
      instructions.push(message.content, message.sections);
    }
  }
  return {
    session,
    at,
    provider,
    model: `${provider}/${id} ${thinking ?? "off"}`,
    start: messages.find(({ role }) => role !== "system")?.timestamp,
    pictures: leftOutIn(messages),
    instructions: digestOf(instructions),
    tools: digestOf(getCurrentTools(messages)),
  };
}

const SENT_KEY = "cacheSent";
const MISSES_KEY = "cacheMisses";

/** Counts what an agent's own chat makes its providers read again, by model and cause. */
export class CacheMisses {
  readonly #kv: Pick<SyncKvStorage, "get" | "put">;
  readonly #onAnswered: () => void;

  constructor(kv: Pick<SyncKvStorage, "get" | "put">, onAnswered: () => void = () => {}) {
    this.#kv = kv;
    this.#onAnswered = onAnswered;
  }

  /** All so far; undefined while there are none. */
  get total(): MissesByModel | undefined {
    return this.#kv.get<MissesByModel>(MISSES_KEY);
  }

  /** The latest request of the chat; undefined before the first. */
  get last(): Answered | undefined {
    return this.#kv.get<Answered>(SENT_KEY);
  }

  #add(model: Model<Api>, kind: MissCause | Warmth, added: Missed): void {
    const name = `${model.provider}/${model.id}`;
    const total = this.total ?? {};
    const sum = sumOfMisses([total[name]?.[kind] ?? NOTHING_MISSED, added]);
    this.#kv.put(MISSES_KEY, { ...total, [name]: { ...total[name], [kind]: sum } });
  }

  #renewed(before: Answered | undefined, at: number, usage: Used, model: Model<Api>): void {
    if (before === undefined || promptOf(usage) === 0) {
      return;
    }
    this.#add(model, "renewed", { times: 1, tokens: promptOf(usage), cost: usage.cost.total });
    this.#kv.put(SENT_KEY, { ...before, at, restedAt: before.restedAt ?? before.at });
  }

  answered(
    before: Answered | undefined,
    sent: Sent,
    message: AssistantMessage,
    model: Model<Api>,
    isSummary: boolean,
  ): void {
    const { usage } = message;
    const prompt = promptOf(usage);
    if (prompt === 0) {
      return;
    }
    const { last } = this;
    if (last === undefined || last.session !== sent.session || last.at <= sent.at) {
      // A summary is asked for at the end of the chat, and the next request goes on without that question.
      this.#kv.put(
        SENT_KEY,
        isSummary && last !== undefined ? { ...last, at: sent.at } : { ...sent, prompt },
      );
    }
    if (before?.session !== sent.session) {
      return;
    }
    const missed = missedOf(before.prompt, usage, model.cost);
    if (missed !== undefined) {
      this.#add(model, causeOf(before, sent), missed);
    } else if (before.restedAt !== undefined && sent.at - before.restedAt > LASTS_MS) {
      const tokens = Math.min(before.prompt, usage.cacheRead);
      const cost = (tokens * (2 * model.cost.input - model.cost.cacheRead)) / 1_000_000;
      this.#add(model, "saved", { times: 1, tokens, cost });
    }
  }

  /** `provider`, whose answers in a chat are counted. Requests that use no cache, such as a summary's own, are not. */
  wrap<TApi extends Api>(provider: Provider<TApi>): Provider<TApi> {
    return {
      ...provider,
      streamSimple: (model, context, options) => {
        const stream = provider.streamSimple(model, context, options);
        const session = options?.sessionId;
        const isSummary = isSummaryRequest(options);
        if (session === undefined || (isSummary && !isAskedInChat(context))) {
          return stream;
        }
        const before = this.#kv.get<Answered>(SENT_KEY);
        const sent = sentOf(model, context, session, options?.reasoning, Date.now());
        stream
          .result()
          .then((message) => {
            if (isRenewal(context)) {
              this.#renewed(before, sent.at, message.usage, model);
            } else {
              this.answered(before, sent, message, model, isSummary);
            }
            this.#onAnswered();
          })
          .catch((error: unknown) => {
            // oxlint-disable-next-line no-console -- Cloudflare Workers Observability ingests structured JSON from console.log.
            console.error(
              JSON.stringify({ event: "cache_misses_uncounted", error: formatError(error) }),
            );
          });
        return stream;
      },
    };
  }
}
