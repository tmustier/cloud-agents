import { lazyStream } from "@earendil-works/pi-ai";
import type {
  Api,
  AssistantMessage,
  AssistantMessageEvent,
  Message,
  Provider,
} from "@earendil-works/pi-ai";
import { SUMMARY } from "./antigravity/conversation.ts";
import { headedSource, isEvent, NO_REPLY, textOf } from "./outcome.ts";
import { isOnePiece, REPEATED_CHARS } from "./repeats.ts";

// pi-durable retries after an error it recognises as transient by words such as "stream was interrupted".
export const REPEATED_ITSELF =
  "The model got stuck repeating itself, so its stream was interrupted.";

const STARTS_SILENT = new RegExp(`^\\s*${NO_REPLY}(?![A-Z_])`);

// On a line of its own, or right after a sentence, as Gemini writes it.
const ENDS_SILENT = new RegExp(`(?:\\n\\s*|(?<=[^\\s\\w\`]))${NO_REPLY}\\s*$`);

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
    const source = text.startsWith(SUMMARY) ? ofRun() : headedSource(text);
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
  const isNews = sources.length > 0 && sources.every((source) => isEvent(source));
  const isStatus = !said.includes("\n") && !said.includes("?");
  return withText(message, isNews && isStatus ? NO_REPLY : said);
}

// After `NO_REPLY` and a stray word, about half of GPT's next replies had such a word too, until one never ended, so a
// reply keeps nothing that a model only rambles.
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
