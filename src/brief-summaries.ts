import type {
  Api,
  Message,
  Provider,
  SimpleStreamOptions,
  TranscriptContext,
} from "@earendil-works/pi-ai";
import { CompactionTask } from "@earendil-works/pi-durable";
import type { CommitChange } from "@earendil-works/pi-durable";

// agent-default (not a user rule): 2026-12-29 — a summary this long takes about 90 seconds to write, so it is mostly ready before the context is full and the agent has to wait for it.
const SUMMARY_CHARS = 15_000;

/**
 * Pi asks for each summary to preserve the one before it, so in a long conversation they only grow, until the agent
 * mostly waits for them: https://github.com/earendil-works/pi/issues/12242.
 */
export const BRIEF_SUMMARY = `This replaces what is said above about an earlier summary. Write the summary anew at every compaction, in at most ${SUMMARY_CHARS.toLocaleString("en")} characters in all, however long the earlier one is: that one is a source, not text to carry over.

- Keep in full: what the user asked for and what of it is still open, their standing instructions, permissions and limits in their own words, the work in hand with its exact paths, ids and commands, and what others were promised or still owe.
- Give finished work one short line per piece of work, not per step, with where its result is.
- Leave out what was superseded, what no next step needs, and what the files, git or the agents it names can tell.

Nothing is lost by leaving it out: the agent can look up every earlier message and tool result with its sessions_sql tool.`;

/** pi-durable's CompactionTask gives its requests the conversation's session and no prompt cache; no other request has both. */
export function isSummaryRequest(options: SimpleStreamOptions | undefined): boolean {
  return options?.sessionId !== undefined && options.cacheRetention === "none";
}

/** How a summary is asked for at the end of the chat itself (`shared-summaries.ts`). */
export const ASKED_IN_CHAT = "[This message is from the platform, not from your user.]";

export const contentText = ({ content }: Message): string =>
  typeof content === "string"
    ? content
    : content.map((part) => (part.type === "text" ? part.text : "")).join("\n");

/** Whether `context` asks for a summary at the end of the chat itself. */
export function isAskedInChat({ messages }: Pick<TranscriptContext, "messages">): boolean {
  const last = messages.at(-1);
  return last?.role === "user" && contentText(last).startsWith(ASKED_IN_CHAT);
}

/** Whether `change` has a run wait for a summary, or ends that. Other summaries are written while the agent works on. */
export function blockingCompaction(change: CommitChange): "runs" | "ended" | undefined {
  if (
    change.type !== "task" ||
    change.value.kind !== CompactionTask.definition.name ||
    change.value.owner === undefined
  ) {
    return undefined;
  }
  return change.value.state.status === "terminal" ? "ended" : "runs";
}

/** `provider`, which keeps the summaries of compactions short. */
export function providerWithBriefSummaries<TApi extends Api>(
  provider: Provider<TApi>,
): Provider<TApi> {
  return {
    ...provider,
    streamSimple: (model, context, options) =>
      provider.streamSimple(
        model,
        isSummaryRequest(options) && !isAskedInChat(context)
          ? {
              ...context,
              messages: [
                ...context.messages,
                { role: "user", content: BRIEF_SUMMARY, timestamp: Date.now() },
              ],
            }
          : context,
        options,
      ),
  };
}
