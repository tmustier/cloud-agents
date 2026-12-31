import type { Context } from "@earendil-works/chord/context";
import {
  AgentDoc,
  CompactionEntry,
  CompactionTask,
  defineExtension,
  GenerationTask,
  hook,
  InboxDoc,
  LiveDoc,
  section,
} from "@earendil-works/pi-durable";
import type {
  ContextView,
  ConversationId,
  Extension,
  Harness,
  HookApi,
} from "@earendil-works/pi-durable";
import { isJsonObject } from "./parse.ts";

/** What `takeOutUnused` needs of the agent whose conversations these are. */
export type LoadedToolsHost = {
  pi: () => Promise<Harness>;
  /** Whether a conversation on this provider keeps its tools, as one whose model remembers them elsewhere must. */
  keepsAll: (provider: string) => boolean;
  /** The tools taken out of a conversation and not loaded again by its latest compaction. */
  takenOut: {
    get: (conversation: ConversationId) => ReadonlyArray<string>;
    put: (conversation: ConversationId, names: ReadonlyArray<string>) => void;
  };
};

/** The tools that a conversation's context shows in use: called anywhere in it, or loaded by what stays from `firstKept`. */
export function toolsInUse(
  { entries, contributions }: Pick<ContextView, "entries" | "contributions">,
  firstKept: number,
): Set<string> {
  const used = new Set<string>();
  for (const [index, messages] of contributions.entries()) {
    const id = entries[index]?.id;
    for (const message of messages) {
      if (message.role === "assistant") {
        for (const part of message.content) {
          if (part.type === "toolCall") {
            used.add(part.name);
          }
        }
      } else if (message.role === "toolResult" && id !== undefined && id >= firstKept) {
        const details: unknown = message.details;
        const loaded = isJsonObject(details) ? details["loaded"] : undefined;
        for (const name of Array.isArray(loaded) ? loaded : []) {
          if (typeof name === "string") {
            used.add(name);
          }
        }
      }
    }
  }
  return used;
}

/** Tells the model which tools are gone, as its summary may say that they are loaded. */
export function takenOutText(names: ReadonlyArray<string>): string | undefined {
  if (names.length === 0) {
    return undefined;
  }
  const counts = new Map<string, number>();
  for (const name of names) {
    const [connection = name, tool] = name.split("__");
    counts.set(connection, tool === undefined ? 0 : (counts.get(connection) ?? 0) + 1);
  }
  const listed = [...counts].map(([name, count]) => (count === 0 ? name : `${count} of ${name}`));
  return `When this conversation is summarized to make room, tools that tool_search loaded and that you haven't called since the summary before are taken out, as every request sends them all. Taken out so far: ${listed.join(", ")}. What was said about them being loaded no longer holds; tool_search loads them again.`;
}

/**
 * Takes the tools that `tool_search` loaded and that nothing calls any more out of a conversation as it is compacted,
 * when the prompt cache is lost anyway. They leave between two requests, so a call that is under way keeps its tool:
 * the moment before a summary written meanwhile is placed, or while the conversation waits for its summary.
 */
export function unusedToolsExtension(host: LoadedToolsHost): Extension {
  const takeOut = async (conversationId: ConversationId, firstKept: number, context: Context) => {
    const pi = await host.pi();
    const conversation = await pi.conversation(conversationId, context);
    if (conversation === undefined) {
      return;
    }
    const used = toolsInUse(await conversation.context(context), firstKept);
    const tools = await conversation.commit(async (tx) => {
      const state = await tx.doc(AgentDoc, conversationId);
      const { modelTools } = state;
      if (
        modelTools === undefined ||
        Array.isArray(modelTools) ||
        modelTools.add === undefined ||
        (state.model !== undefined && host.keepsAll(state.model.provider))
      ) {
        return undefined;
      }
      const loaded = [...modelTools.add];
      const kept = loaded.filter((name) => used.has(name));
      if (kept.length < loaded.length) {
        modelTools.add = kept;
      }
      return { kept, gone: loaded.filter((name) => !used.has(name)) };
    }, context);
    if (tools !== undefined && tools.gone.length > 0) {
      const kept = new Set(tools.kept);
      const before = host.takenOut.get(conversationId);
      host.takenOut.put(
        conversationId,
        [...new Set([...before, ...tools.gone])].filter((name) => !kept.has(name)),
      );
    }
  };

  const beforePlacing = async (api: HookApi, context: Context): Promise<undefined> => {
    const inbox = await api.snapshot(InboxDoc, api.conversationId, context);
    const summary = inbox?.items.findLast(
      (item) => item.mode === "write" && item.entry["kind"] === CompactionEntry.kind,
    );
    const head = summary?.mode === "write" ? summary.entry["head"] : undefined;
    if (typeof head === "number") {
      await takeOut(api.conversationId, head, context);
    }
  };

  return defineExtension({
    name: "unused-tools",
    sections: [
      section("tools-taken-out", ({ conversationId }) =>
        takenOutText(host.takenOut.get(conversationId)),
      ),
    ],
    hooks: [
      hook(GenerationTask, {
        afterTools: (_assistant, _results, api, context) => beforePlacing(api, context),
        onYield: (_answer, api, context) => beforePlacing(api, context),
      }),
      hook(CompactionTask, {
        beforeCompact: async ({ firstKept }, api, context) => {
          const live = await api.snapshot(LiveDoc, api.conversationId, context);
          const isWaitedFor =
            live?.compactions?.find(({ taskId }) => taskId === api.taskId)?.blocking === true;
          if (isWaitedFor || live?.run === undefined) {
            await takeOut(api.conversationId, firstKept, context);
          }
          return undefined;
        },
      }),
    ],
  });
}
