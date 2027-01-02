import type {
  Api,
  AssistantMessage,
  Provider,
  SimpleStreamOptions,
  TranscriptContext,
} from "@earendil-works/pi-ai";
import { isSummaryRequest } from "./brief-summaries.ts";
import { ANTIGRAVITY_API, measuredStart, partsOf, textOf } from "./context-parts.ts";
import type { Shaping, StartingContext } from "./context-parts.ts";
import { RENEWAL, requestsOf } from "./miss-counter.ts";
import { formatError } from "./parse.ts";

const COMPACTED = "The conversation history before this point was compacted";

/**
 * Whether a request is the first of a conversation: nothing in it was answered yet, and it isn't what is left of an
 * older one.
 */
export function isFirstRequest({ messages }: Pick<TranscriptContext, "messages">): boolean {
  const said = messages.filter(({ role }) => role !== "system");
  const first = said[0];
  return (
    first !== undefined &&
    said.every(({ role }) => role === "user") &&
    said.at(-1)?.content !== RENEWAL &&
    !textOf(first.content).startsWith(COMPACTED)
  );
}

const KEY = "startingContext";

export class StartingContexts {
  readonly #kv: Pick<SyncKvStorage, "get" | "put">;
  readonly #onMeasured: (start: StartingContext) => void;

  constructor(
    kv: Pick<SyncKvStorage, "get" | "put">,
    onMeasured: (start: StartingContext) => void = () => {},
  ) {
    this.#kv = kv;
    this.#onMeasured = onMeasured;
  }

  get start(): StartingContext | undefined {
    return this.#kv.get<StartingContext>(KEY);
  }

  #answered(start: StartingContext, message: AssistantMessage, isCli: boolean): void {
    const first = requestsOf(message).find(
      ({ input, cacheRead, cacheWrite }) => input + cacheRead + cacheWrite > 0,
    );
    if (first === undefined || this.start !== undefined) {
      return;
    }
    const measured = measuredStart(start, first.input + first.cacheRead + first.cacheWrite, isCli);
    this.#kv.put(KEY, measured);
    this.#onMeasured(measured);
  }

  wrap<TApi extends Api>(
    provider: Provider<TApi>,
    shapingOf: (context: TranscriptContext) => Shaping = () => ({}),
  ): Provider<TApi> {
    return {
      ...provider,
      streamSimple: (model, context, options) => {
        const stream = provider.streamSimple(model, context, options);
        if (!this.#isStart(context, options)) {
          return stream;
        }
        const at = Date.now();
        stream
          .result()
          .then((message) => {
            this.#answered(
              {
                at,
                model: `${model.provider}/${model.id}`,
                ...partsOf(model, context, shapingOf(context)),
              },
              message,
              model.api === ANTIGRAVITY_API,
            );
          })
          .catch((error: unknown) => {
            // oxlint-disable-next-line no-console -- Cloudflare Workers Observability ingests structured JSON from console.log.
            console.error(
              JSON.stringify({ event: "starting_context_uncounted", error: formatError(error) }),
            );
          });
        return stream;
      },
    };
  }

  #isStart(context: TranscriptContext, options: SimpleStreamOptions | undefined): boolean {
    return (
      this.start === undefined &&
      options?.sessionId !== undefined &&
      !isSummaryRequest(options) &&
      isFirstRequest(context)
    );
  }
}
