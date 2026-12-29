import { lazyStream } from "@earendil-works/pi-ai";
import type { Api, AssistantMessageEvent, Provider } from "@earendil-works/pi-ai";

// agent-default (not a user rule): 2026-12-29 — in the 50,000 replies kept by then, only nine repeated a short piece for even 500 characters, and all nine were a model that no longer got out of it.
const REPEATED_CHARS = 2000;
// agent-default (not a user rule): 2026-12-29 — the longest piece among those nine had 17 characters.
const LONGEST_PIECE = 200;

/** pi-durable asks again after an error it knows as passing, which it tells by words such as "stream was interrupted". */
export const REPEATED_ITSELF =
  "The model got stuck repeating itself, so its stream was interrupted.";

/** Whether `text` is one short piece over and over. */
function isOnePiece(text: string): boolean {
  const piece = text.indexOf(text.slice(0, LONGEST_PIECE), 1);
  return piece > 0 && piece <= LONGEST_PIECE && text.startsWith(text.slice(piece));
}

/**
 * `provider`, whose reply fails once the model only repeats itself, instead of going on to its output limit and
 * passing for an answer. What a tool is called with may repeat: a file can.
 */
export function providerWithoutRepeating<TApi extends Api>(
  provider: Provider<TApi>,
): Provider<TApi> {
  return {
    ...provider,
    streamSimple: (model, context, options) => {
      const repeating = new AbortController();
      const signal =
        options?.signal === undefined
          ? repeating.signal
          : AbortSignal.any([options.signal, repeating.signal]);
      return lazyStream(model, async () =>
        untilRepeating(provider.streamSimple(model, context, { ...options, signal }), () =>
          repeating.abort(),
        ),
      );
    },
  };
}

async function* untilRepeating(
  events: AsyncIterable<AssistantMessageEvent>,
  stop: () => void,
): AsyncGenerator<AssistantMessageEvent> {
  let latest = "";
  for await (const event of events) {
    yield event;
    if (event.type === "text_start" || event.type === "thinking_start") {
      latest = "";
    } else if (event.type === "text_delta" || event.type === "thinking_delta") {
      latest = (latest + event.delta).slice(-REPEATED_CHARS);
      if (latest.length === REPEATED_CHARS && isOnePiece(latest)) {
        stop();
        const error = {
          ...event.partial,
          stopReason: "error" as const,
          errorMessage: REPEATED_ITSELF,
        };
        yield { type: "error", reason: "error", error };
        return;
      }
    }
  }
}
