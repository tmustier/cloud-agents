import { isContextOverflow, lazyStream } from "@earendil-works/pi-ai";
import type {
  Api,
  AssistantMessage,
  AssistantMessageEvent,
  Message,
  Model,
  Provider,
  Usage,
} from "@earendil-works/pi-ai";
import type { Context } from "@earendil-works/chord/context";
import { CompactionEntry, LiveDoc } from "@earendil-works/pi-durable";
import type { ConversationId, EntryId, EntryRecord, Harness } from "@earendil-works/pi-durable";
import { digest } from "./approvals.ts";
import { isJsonObject } from "./parse.ts";
import { estimateContextTokens } from "@earendil-works/pi-ai/utils/estimate";
import {
  ASKED_IN_CHAT,
  BRIEF_SUMMARY,
  contentText,
  isAskedInChat,
  isSummaryRequest,
} from "./brief-summaries.ts";

// agent-default (not a user rule): 2026-12-31 — how long a provider may still have the start of a chat cached: an hour at Anthropic, as asked for, and up to an hour at OpenAI.
const CACHED_FOR_MS = 60 * 60_000;
// agent-default (not a user rule): 2026-12-31 — what a summary and the thinking before it get in the context window.
const ROOM_FOR_SUMMARY = 32_000;

const END_OF_TRANSCRIPT = "</conversation>";

/** What pi-durable asks after the transcript in its summary request, with the focus the owner gave, if any. */
function instructionsIn(messages: ReadonlyArray<Message>): string | undefined {
  const asked = messages.find(({ role }) => role === "user");
  const text = asked === undefined ? "" : contentText(asked);
  const end = text.lastIndexOf(END_OF_TRANSCRIPT);
  return end === -1 ? undefined : text.slice(end + END_OF_TRANSCRIPT.length).trim();
}

function askedInChat(instructions: string): string {
  return `${ASKED_IN_CHAT} This conversation is about to be compacted to make room: a summary that you write now replaces it, but for the latest messages, which stay word for word after it. Don't go on with the work and don't call a tool: answer with the summary alone, in text.

${instructions}

${BRIEF_SUMMARY}`;
}

/**
 * Whether `model` likely has the start of `chat` cached, which then costs less to read than `transcript` at the full
 * price, and has room for a summary after it. A transcript can be short, as of a chat whose latest message is huge.
 */
export function isWorthSharing(
  model: Pick<Model<Api>, "provider" | "id" | "contextWindow" | "cost">,
  chat: ReadonlyArray<Message>,
  transcript: ReadonlyArray<Message>,
  now: number,
): boolean {
  const last = chat.findLast(
    (message) => message.role === "assistant" && message.usage.totalTokens > 0,
  );
  const { tokens } = estimateContextTokens(chat);
  return (
    last?.role === "assistant" &&
    last.provider === model.provider &&
    last.model === model.id &&
    last.usage.cacheRead + last.usage.cacheWrite > 0 &&
    now - last.timestamp < CACHED_FOR_MS &&
    tokens + ROOM_FOR_SUMMARY < model.contextWindow &&
    tokens * model.cost.cacheRead <= estimateContextTokens(transcript).tokens * model.cost.input
  );
}

function isSummary({ stopReason, content }: AssistantMessage): boolean {
  return (
    stopReason === "stop" &&
    content.some((part) => part.type === "text" && part.text.trim() !== "") &&
    content.every((part) => part.type !== "toolCall")
  );
}

function sum(one: Usage, other: Usage): Usage {
  return {
    ...other,
    input: one.input + other.input,
    output: one.output + other.output,
    cacheRead: one.cacheRead + other.cacheRead,
    cacheWrite: one.cacheWrite + other.cacheWrite,
    totalTokens: one.totalTokens + other.totalTokens,
    cost: {
      input: one.cost.input + other.cost.input,
      output: one.cost.output + other.cost.output,
      cacheRead: one.cost.cacheRead + other.cost.cacheRead,
      cacheWrite: one.cost.cacheWrite + other.cost.cacheWrite,
      total: one.cost.total + other.cost.total,
    },
  };
}

export type SummaryHost = {
  /** The chat that the summary under way for a session is of, as its latest request had it. */
  chatOf: (sessionId: string) => Promise<ReadonlyArray<Message> | undefined>;
  /** Told what a summary took, before it is stored. */
  wrote: (summary: string, message: AssistantMessage) => Promise<void>;
};

/** The text of a summary, as pi-durable takes it from an answer. */
const summaryOf = (message: AssistantMessage): string =>
  message.content
    .flatMap((part) => (part.type === "text" ? [part.text] : []))
    .join("\n")
    .trim();

/**
 * `provider`, asked for the summary of a compaction at the end of the chat, which it has cached, rather than about a
 * transcript, which it reads at the full price. An answer that isn't a summary is asked for again the other way.
 */
export function providerWithSharedSummaries<TApi extends Api>(
  provider: Provider<TApi>,
  host: SummaryHost,
): Provider<TApi> {
  return {
    ...provider,
    streamSimple: (model, context, options) => {
      const sessionId = options?.sessionId;
      const instructions = instructionsIn(context.messages);
      if (sessionId === undefined || !isSummaryRequest(options) || instructions === undefined) {
        return provider.streamSimple(model, context, options);
      }
      const answers = async function* (): AsyncGenerator<AssistantMessageEvent> {
        const chat = await host.chatOf(sessionId);
        let message: AssistantMessage | undefined;
        if (chat !== undefined && isWorthSharing(model, chat, context.messages, Date.now())) {
          const content = askedInChat(instructions);
          const messages = [...chat, { role: "user" as const, content, timestamp: Date.now() }];
          message = await provider.streamSimple(model, { ...context, messages }, options).result();
        }
        if (
          message === undefined ||
          (!isSummary(message) &&
            (message.stopReason === "toolUse" ||
              message.stopReason === "stop" ||
              isContextOverflow(message)))
        ) {
          const earlier = message?.usage;
          message = await provider.streamSimple(model, context, options).result();
          if (earlier !== undefined) {
            message = { ...message, usage: sum(earlier, message.usage) };
          }
        }
        if (isSummary(message)) {
          await host.wrote(summaryOf(message), message);
        }
        const reason = message.stopReason;
        yield reason === "error" || reason === "aborted" || reason === "pending"
          ? { type: "error", reason: reason === "aborted" ? reason : "error", error: message }
          : { type: "done", reason, message };
      };
      return lazyStream(model, async () => answers(), undefined, options?.signal);
    },
  };
}

/** `provider`, which gives a summary asked for in the chat the cache that the chat's own requests have. */
export function providerWithSummaryCache<TApi extends Api>(
  provider: Provider<TApi>,
): Provider<TApi> {
  return {
    ...provider,
    streamSimple: (model, context, options) =>
      provider.streamSimple(
        model,
        context,
        isSummaryRequest(options) && isAskedInChat(context)
          ? { ...options, cacheRetention: undefined }
          : options,
      ),
  };
}

const STORED_SUMMARY = /<summary>\n([^]*)\n<\/summary>$/;

/** Where what the summary of the compaction `entry` took is kept, as `wrote` had it; undefined for another entry. */
export async function summaryKeyOf(
  entry: Pick<EntryRecord, "kind" | "model">,
): Promise<string | undefined> {
  const [message] = entry.kind === CompactionEntry.kind ? (entry.model ?? []) : [];
  const summary =
    message === undefined ? undefined : STORED_SUMMARY.exec(contentText(message))?.[1];
  return summary === undefined ? undefined : summaryKey(summary);
}

export const summaryKey = async (summary: string): Promise<string> =>
  `summaryCost:${await digest("summary", summary)}`;

/** The chat as the summary under way in `conversationId` found it, which is what the agent's latest request then had. */
export async function chatBeingSummarized(
  pi: Pick<Harness, "snapshot" | "getTask" | "conversation">,
  conversationId: ConversationId,
  context: Context,
): Promise<ReadonlyArray<Message> | undefined> {
  const live = await pi.snapshot(LiveDoc, conversationId, context);
  const tasks = await Promise.all(
    (live?.compactions ?? []).map(({ taskId }) => pi.getTask(taskId, context)),
  );
  const tails = tasks.flatMap((task) => {
    const state = task?.state;
    const checkpoint = state !== undefined && "checkpoint" in state ? state.checkpoint : undefined;
    return isJsonObject(checkpoint) && checkpoint["phase"] === "summarize"
      ? [checkpoint["tail"]]
      : [];
  });
  const [tail] = tails;
  // Two at once can't be told apart by their requests.
  if (tails.length !== 1 || typeof tail !== "number") {
    return undefined;
  }
  const conversation = await pi.conversation(conversationId, context);
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- pi-durable's own checkpoint holds the entry's ID.
  return (await conversation?.context(context, { at: tail as EntryId }))?.messages;
}
