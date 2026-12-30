import { lazyStream } from "@earendil-works/pi-ai";
import type {
  Api,
  AssistantMessage,
  AssistantMessageEvent,
  Message,
  Provider,
} from "@earendil-works/pi-ai";
import { NO_REPLY } from "./outcome.ts";
import { isOnePiece, REPEATED_CHARS } from "./repeats.ts";

/** pi-durable asks again after an error it knows as passing, which it tells by words such as "stream was interrupted". */
export const REPEATED_ITSELF =
  "The model got stuck repeating itself, so its stream was interrupted.";

const STARTS_SILENT = new RegExp(`^\\s*${NO_REPLY}(?![A-Z_])`);

/** Whether something other than the owner is what the model answers: they may ask what `NO_REPLY` is. */
function isWoken(messages: ReadonlyArray<Pick<Message, "role" | "content">>): boolean {
  const content = messages.findLast(({ role }) => role === "user")?.content ?? "";
  const text =
    typeof content === "string" ? content : content.find((part) => part.type === "text")?.text;
  return /^\[source=(?!user )/.test(text ?? "");
}

/** `message` as `NO_REPLY` alone, if that is how it begins and it calls no tool. */
function silenceOf(message: AssistantMessage): AssistantMessage | undefined {
  const [first] = message.content.filter((part) => part.type === "text");
  if (
    first === undefined ||
    !STARTS_SILENT.test(first.text) ||
    message.content.some((part) => part.type === "toolCall")
  ) {
    return undefined;
  }
  return {
    ...message,
    stopReason: "stop",
    content: message.content
      .filter((part) => part === first || part.type !== "text")
      .map((part) => (part.type === "text" ? { ...part, text: NO_REPLY } : part)),
  };
}

/**
 * `provider`, whose replies keep nothing that a model only rambles, since it takes that up again from the conversation:
 * after `NO_REPLY` and a stray word, about half of GPT's next ones had such a word too, until one never ended.
 *
 * - What follows `NO_REPLY` goes, when the agent was woken by anything but its owner.
 * - A reply fails once it only repeats itself, instead of going on to its output limit and passing for an answer. What a
 *   tool is called with may repeat: a file can.
 */
export function providerWithoutRambling<TApi extends Api>(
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
        withoutRambling(
          provider.streamSimple(model, context, { ...options, signal }),
          isWoken(context.messages) ? silenceOf : () => undefined,
          () => repeating.abort(),
        ),
      );
    },
  };
}

async function* withoutRambling(
  events: AsyncIterable<AssistantMessageEvent>,
  silence: typeof silenceOf,
  stop: () => void,
): AsyncGenerator<AssistantMessageEvent> {
  let latest = "";
  for await (const event of events) {
    if (event.type === "done") {
      const silent = silence(event.message);
      yield silent === undefined ? event : { type: "done", reason: "stop", message: silent };
      continue;
    }
    yield event;
    if (event.type === "text_start" || event.type === "thinking_start") {
      latest = "";
    } else if (event.type === "text_delta" || event.type === "thinking_delta") {
      latest = (latest + event.delta).slice(-REPEATED_CHARS);
      if (latest.length === REPEATED_CHARS && isOnePiece(latest)) {
        stop();
        const message = silence(event.partial);
        yield message === undefined
          ? {
              type: "error",
              reason: "error",
              error: { ...event.partial, stopReason: "error", errorMessage: REPEATED_ITSELF },
            }
          : { type: "done", reason: "stop", message };
        return;
      }
    }
  }
}
