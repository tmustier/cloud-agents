import { lazyStream } from "@earendil-works/pi-ai";
import type {
  Api,
  AssistantMessage,
  AssistantMessageEvent,
  Message,
  Provider,
} from "@earendil-works/pi-ai";
import { SUMMARY } from "./antigravity/conversation.ts";
import { NO_REPLY, textOf } from "./outcome.ts";
import { isOnePiece, REPEATED_CHARS } from "./repeats.ts";

/** pi-durable asks again after an error it knows as passing, which it tells by words such as "stream was interrupted". */
export const REPEATED_ITSELF =
  "The model got stuck repeating itself, so its stream was interrupted.";

const STARTS_SILENT = new RegExp(`^\\s*${NO_REPLY}(?![A-Z_])`);

// On a line of its own, or right behind a sentence, as Gemini writes it.
const ENDS_SILENT = new RegExp(`(?:\\n\\s*|(?<=[^\\s\\w\`]))${NO_REPLY}\\s*$`);

/** News that nobody waits for an answer to. */
const EVENTS: ReadonlySet<string> = new Set(["schedule", "webhook", "watchdog", "child_result"]);

/** Where each message comes from that the model has yet to answer, newest first. `ofRun` says it for those compacted. */
function sourcesOf(
  messages: ReadonlyArray<Message>,
  ofRun: () => string | undefined,
): ReadonlyArray<string> {
  const answered = messages.findLastIndex(
    (message) =>
      message.role === "assistant" &&
      message.stopReason === "stop" &&
      !message.content.some((part) => part.type === "toolCall"),
  );
  const sources = messages.slice(answered + 1).flatMap((message) => {
    if (message.role !== "user") {
      return [];
    }
    const { content } = message;
    const text =
      (typeof content === "string"
        ? content
        : content.find((part) => part.type === "text")?.text) ?? "";
    const source = text.startsWith(SUMMARY) ? ofRun() : /^\[source=([\w-]+) /.exec(text)?.[1];
    return [source ?? "user"];
  });
  return sources.toReversed();
}

const withText = (message: AssistantMessage, text: string): AssistantMessage => {
  const first = message.content.find((part) => part.type === "text");
  return {
    ...message,
    stopReason: "stop",
    content: message.content
      .filter((part) => part === first || part.type !== "text")
      .map((part) => (part.type === "text" ? { ...part, text } : part)),
  };
};

/**
 * `message`, which calls no tool, as it was meant when it has `NO_REPLY` and more; undefined when it is fine as it is.
 *
 * - Nothing but `NO_REPLY` is left of one that begins with it, unless the owner asked: they may ask what it is.
 * - A line of status before it goes too when nothing but news waits for an answer. It would pass for an answer, and
 *   have a thread come back to its owner who had read it.
 * - Anything else before it is an answer, which keeps its words and loses the `NO_REPLY`.
 */
function asMeant(
  message: AssistantMessage,
  sources: ReadonlyArray<string>,
): AssistantMessage | undefined {
  if (message.content.some((part) => part.type === "toolCall")) {
    return undefined;
  }
  const text = textOf(message);
  if (STARTS_SILENT.test(text)) {
    return (sources[0] ?? "user") === "user" ? undefined : withText(message, NO_REPLY);
  }
  const end = message.stopReason === "length" ? null : ENDS_SILENT.exec(text);
  if (end === null) {
    return undefined;
  }
  const said = text.slice(0, end.index).trimEnd();
  const isNews = sources.length > 0 && sources.every((source) => EVENTS.has(source));
  const isStatus = !said.includes("\n") && !said.includes("?");
  return withText(message, isNews && isStatus ? NO_REPLY : said);
}

/**
 * `provider`, whose replies keep nothing that a model only rambles, since it takes that up again from the conversation:
 * after `NO_REPLY` and a stray word, about half of GPT's next ones had such a word too, until one never ended.
 *
 * - What is beside `NO_REPLY` goes, or the `NO_REPLY` itself, as `asMeant` has it. `sourceOfRun` says what the run
 *   answers, for when the conversation no longer does.
 * - A reply fails once it only repeats itself, instead of going on to its output limit and passing for an answer. What a
 *   tool is called with may repeat: a file can.
 */
export function providerWithoutRambling<TApi extends Api>(
  provider: Provider<TApi>,
  sourceOfRun: () => string | undefined = () => undefined,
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
          (message) => asMeant(message, sourcesOf(context.messages, sourceOfRun)),
          () => repeating.abort(),
        ),
      );
    },
  };
}

async function* withoutRambling(
  events: AsyncIterable<AssistantMessageEvent>,
  meant: (message: AssistantMessage) => AssistantMessage | undefined,
  stop: () => void,
): AsyncGenerator<AssistantMessageEvent> {
  let latest = "";
  for await (const event of events) {
    if (event.type === "done") {
      const message = meant(event.message);
      yield message === undefined ? event : { type: "done", reason: "stop", message };
      continue;
    }
    yield event;
    if (event.type === "text_start" || event.type === "thinking_start") {
      latest = "";
    } else if (event.type === "text_delta" || event.type === "thinking_delta") {
      latest = (latest + event.delta).slice(-REPEATED_CHARS);
      if (latest.length === REPEATED_CHARS && isOnePiece(latest)) {
        stop();
        const message = STARTS_SILENT.test(textOf(event.partial))
          ? meant(event.partial)
          : undefined;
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
