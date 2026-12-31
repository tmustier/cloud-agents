import { head, tail } from "./clip.ts";
import { isDeepStrictEqual } from "node:util";
import type {
  AgentState,
  ConversationView,
  ConversationWindow,
  ConversationWatch,
  EntryId,
  EntryRecord,
  InboxState,
  JsonObject,
  LiveState,
} from "@earendil-works/pi-durable";
import { writtenBy } from "../clients/pi-roam/shared/chat-model.ts";
import { checkerOf } from "./last-exchange";
import type { SelectedModel } from "./models";
import { isJsonObject } from "./parse";
import { picturesOf, withoutSender } from "./pi-session/input";
import { explainRunFailure, withoutFileList } from "./protocol";
import { IDLE } from "./timeline";
import type {
  LiveTool,
  QueuedMessage,
  TimelineAppend,
  TimelineEntry,
  TimelineEvent,
  TimelineFile,
  TimelineLive,
  TimelinePage,
  TimelinePart,
} from "./timeline";

// agent-default (not a user rule): 2026-12-21 — longest text or tool argument sent before its middle is left out.
const MAX_TEXT = 8000;

/** The parts of pi-durable's `EntryRecord` and `ConversationView` a timeline is made from. */
type SourceEntry = Pick<EntryRecord, "kind" | "model" | "data"> & { readonly id: number };
type SourceView = Pick<ConversationView, "docs"> & {
  readonly entries: ReadonlyArray<SourceEntry>;
  readonly before?: number;
};

export type TimelineCursor = { from: EntryId; revision: string };

function isEntryId(id: number): id is EntryId {
  return Number.isSafeInteger(id) && id > 0;
}

/** The first raw record to watch, or no cursor for a normal full snapshot. */
export function readTimelineCursor(params: URLSearchParams): TimelineCursor | undefined {
  const after = params.get("after");
  const revision = params.get("revision");
  if (!revision || !after || !/^[1-9]\d*$/.test(after)) {
    return undefined;
  }
  const from = Number(after) + 1;
  return isEntryId(from) ? { from, revision } : undefined;
}

/** Attach atomically at a proven boundary, falling back to a full window when the cursor no longer connects. */
export async function watchTimeline(
  session: { watch(window?: ConversationWindow): Promise<ConversationWatch> },
  revision: string,
  page: number,
  cursor?: TimelineCursor,
): Promise<{ watch: ConversationWatch; after?: number }> {
  if (cursor?.revision === revision) {
    const after = cursor.from - 1;
    // pi-durable returns the newest `min` instead when more than `max` records follow the cursor.
    const watch = await session.watch({ from: cursor.from, min: page, max: page });
    if (watch.value.before === after) {
      return { watch, after };
    }
    if (watch.value.before !== undefined && watch.value.before > after) {
      return { watch };
    }
    await watch.stop();
  }
  return { watch: await session.watch() };
}

type Content = ReadonlyArray<
  | { type: "text"; text: string }
  | { type: "thinking"; thinking: string }
  | { type: "image"; mimeType: string }
  | { type: "toolCall"; id: string; name: string; arguments: unknown }
>;

type Clip = (text: string) => string;

const whole: Clip = (text) => text;

function shorten(text: string): string {
  if (text.length <= MAX_TEXT) {
    return text;
  }
  const half = MAX_TEXT / 2;
  const first = head(text, half);
  const last = tail(text, half);
  return `${first}\n… ${text.length - first.length - last.length} characters left out …\n${last}`;
}

/** `full` keeps every character; otherwise long tool text is shortened and the entry marked `clipped`. */
export function toTimelineEntry(entry: SourceEntry, full = false): TimelineEntry | undefined {
  const clip = full ? whole : shorten;
  const result: TimelineEntry = { id: entry.id, role: "user", parts: [] };
  if (
    entry.kind === "cloud.stopped" &&
    isJsonObject(entry.data) &&
    typeof entry.data["at"] === "number"
  ) {
    return {
      ...result,
      source: "stopped",
      ...(typeof entry.data["author"] === "string" && { author: entry.data["author"] }),
      at: entry.data["at"],
      parts: [{ type: "text", text: "Stopped" }],
    };
  }
  let pictures = 0;
  for (const message of entry.model ?? []) {
    const from = pictures;
    pictures += picturesOf(entry, message).length;
    if (message.role === "user") {
      result.at = message.timestamp;
      result.parts.push(...userParts(withoutSender(entry, message.content)));
    } else if (message.role === "assistant") {
      result.role = "assistant";
      result.at = message.timestamp;
      result.model = `${message.provider}/${message.model}`;
      if (message.usage.totalTokens > 0 && message.errorMessage === undefined) {
        result.context = message.usage.totalTokens;
        const { input, cacheRead, cacheWrite } = message.usage;
        const prompt = input + cacheRead + cacheWrite;
        if (prompt > 0) {
          result.cached = cacheRead / prompt;
        }
      }
      if (message.errorMessage !== undefined) {
        result.error = message.errorMessage;
      }
      if (message.stopReason === "aborted") {
        result.cut = true;
      }
      result.parts.push(...contentParts(message.content, clip));
    } else if (message.role === "toolResult") {
      result.role = "tool";
      result.at = message.timestamp;
      const text = plainText(message.content);
      const part: Extract<TimelinePart, { type: "tool_result" }> = {
        type: "tool_result",
        callId: message.toolCallId,
        name: message.toolName,
        text: clip(text),
        isError: message.isError,
      };
      if (part.text !== text) {
        part.clipped = true;
      }
      const details: unknown = message.details;
      if (isJsonObject(details) && typeof details["patch"] === "string") {
        part.patch = clip(details["patch"]);
        if (part.patch !== details["patch"]) {
          part.patchClipped = true;
        }
      }
      if (message.durationMs !== undefined) {
        part.durationMs = message.durationMs;
      }
      if (pictures > from) {
        part.images = Array.from({ length: pictures - from }, (_, index) => from + index);
      }
      result.parts.push(part);
    }
  }
  if (
    entry.kind === "cloud.withdrawn" &&
    isJsonObject(entry.data) &&
    typeof entry.data["text"] === "string"
  ) {
    result.parts = [{ type: "text", text: entry.data["text"] }];
    if (typeof entry.data["at"] === "number") {
      result.at = entry.data["at"];
    }
  } else if (entry.kind === "pi.compaction") {
    result.role = "summary";
  } else if (entry.kind === "pi.reset") {
    result.role = "reset";
  } else if (result.parts.length === 0 && result.role !== "assistant") {
    return undefined;
  }
  if (
    (entry.kind === "cloud.message" || entry.kind === "cloud.withdrawn") &&
    isJsonObject(entry.data)
  ) {
    if (typeof entry.data["source"] === "string") {
      result.source = entry.kind === "cloud.withdrawn" ? "withdrawn" : entry.data["source"];
    }
    if (typeof entry.data["messageId"] === "string") {
      result.messageId = entry.data["messageId"];
    }
    if (typeof entry.data["author"] === "string") {
      result.author = entry.data["author"];
    }
    const files = filesOf(entry);
    if (files.length > 0) {
      result.files = files;
      result.parts = withoutFiles(result.parts, files);
    }
  }
  Object.assign(result, checkerOf(entry));
  if (
    result.parts.some(
      (part) =>
        (part.type === "tool_call" && part.clipped) ||
        (part.type === "tool_result" && (part.clipped || part.patchClipped)),
    )
  ) {
    result.clipped = true;
  }
  return result;
}

export function toTimelineEntries(entries: ReadonlyArray<SourceEntry>): Array<TimelineEntry> {
  return entries.flatMap((entry) => toTimelineEntry(entry) ?? []);
}

/** The newest `size` raw records, supplied newest first, and the cursor for the next older page. */
export function toTimelinePage(entries: ReadonlyArray<SourceEntry>, size: number): TimelinePage {
  const page: TimelinePage = { entries: toTimelineEntries(entries.slice(0, size).reverse()) };
  const next = entries[size];
  if (next !== undefined) {
    page.earlier = next.id;
  }
  return page;
}

function toTimelineLive(
  live: LiveState | undefined,
  queued: TimelineLive["queued"],
  agent?: AgentState,
): TimelineLive {
  const result: TimelineLive = {
    ...IDLE,
    busy: live?.run !== undefined,
    partial: contentParts(live?.generation?.message?.content ?? [], shorten),
    tools: (live?.tools ?? []).map(toLiveTool),
    queued,
    compacting: (live?.compactions ?? []).length > 0,
  };
  const model: SelectedModel | undefined = agent?.model;
  if (model !== undefined) {
    result.model = `${model.provider}/${model.modelId}`;
    if (model.speed !== undefined) {
      result.speed = model.speed;
    }
  }
  if (model?.persistent) {
    result.thinking = "persistent";
  } else if (agent?.thinkingLevel !== undefined) {
    result.thinking = agent.thinkingLevel;
  }
  if (live?.generation?.retry !== undefined) {
    result.retry = { at: live.generation.retry.at, error: live.generation.retry.error };
  }
  if (live?.compactionFailure?.trigger === "manual") {
    result.compactionFailure = shorten(live.compactionFailure.error);
  }
  if (live?.runFailure !== undefined) {
    result.failure = explainRunFailure(live.runFailure);
  }
  return result;
}

function toQueued(item: Exclude<InboxState["items"][number], { mode: "write" }>): QueuedMessage {
  const entry = item.entry ?? { kind: "" };
  const files = filesOf(entry);
  const parts = withoutFiles(userParts(withoutSender(entry, item.content)), files);
  const queued: QueuedMessage = {
    id: Number(item.id),
    text: plainText(parts),
    steer: item.mode === "steer",
  };
  if (entry.kind === "cloud.message" && isJsonObject(entry.data)) {
    if (typeof entry.data["messageId"] === "string") {
      queued.messageId = entry.data["messageId"];
    }
    if (typeof entry.data["source"] === "string") {
      queued.source = entry.data["source"];
    }
    if (typeof entry.data["author"] === "string") {
      queued.author = entry.data["author"];
    }
  }
  if (files.length > 0) {
    queued.files = files;
  }
  return queued;
}

/** What a person wrote that was taken back before the agent read it. */
export type UnreadMessage = { text: string; files: Array<TimelineFile> };

export function toUnread(text: string, data: JsonObject): UnreadMessage {
  const files = filesOf({ kind: "cloud.withdrawn", data });
  const author = typeof data["author"] === "string" ? data["author"] : undefined;
  return { text: writtenBy(author, files.length === 0 ? text : withoutFileList(text)), files };
}

/** The files a message brought, as `Agent.deliver` recorded them. */
function filesOf(entry: { readonly kind: string; readonly data?: unknown }): Array<TimelineFile> {
  if (
    (entry.kind !== "cloud.message" && entry.kind !== "cloud.withdrawn") ||
    !isJsonObject(entry.data)
  ) {
    return [];
  }
  const files: unknown = entry.data["files"];
  return (Array.isArray(files) ? files : []).flatMap((file: unknown): Array<TimelineFile> =>
    isJsonObject(file) &&
    typeof file["id"] === "string" &&
    typeof file["name"] === "string" &&
    typeof file["contentType"] === "string" &&
    typeof file["size"] === "number"
      ? [
          {
            id: file["id"],
            name: file["name"],
            contentType: file["contentType"],
            size: file["size"],
          },
        ]
      : [],
  );
}

/** The parts a person wrote: `files` show as themselves, not as the text and images the model got. */
function withoutFiles(
  parts: Array<TimelinePart>,
  files: ReadonlyArray<TimelineFile>,
): Array<TimelinePart> {
  return files.length === 0
    ? parts
    : parts.flatMap((part): Array<TimelinePart> => {
        if (part.type !== "text") {
          return part.type === "image" ? [] : [part];
        }
        const text = withoutFileList(part.text);
        return text === "" ? [] : [{ type: "text", text }];
      });
}

function toLiveTool(slot: NonNullable<LiveState["tools"]>[number]): LiveTool {
  return {
    callId: slot.callId,
    name: slot.name,
    status: slot.status === "sleeping" || slot.status === "waiting" ? "parked" : slot.status,
    output: shorten(slot.output ?? ""),
  };
}

/** Turns successive views of one conversation into the events a client needs to follow it. */
export class TimelineFeed {
  #newest = -1;
  #live: TimelineLive = IDLE;
  #inbox: InboxState | undefined;
  readonly #argumentDeltas: boolean;

  constructor(argumentDeltas = false) {
    this.#argumentDeltas = argumentDeltas;
  }

  #readLive(view: SourceView): TimelineLive {
    const { "pi.live": live, "pi.inbox": raw, "pi.agent": agent } = view.docs;
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- pi-durable types a view's documents as JSON objects; this one is its InboxDoc.
    const inbox = raw as InboxState | undefined;
    // pi-durable's successive immutable views share the documents a commit left alone.
    const queued =
      inbox === this.#inbox
        ? this.#live.queued
        : (inbox?.items ?? []).flatMap((item) => (item.mode === "write" ? [] : toQueued(item)));
    this.#inbox = inbox;
    return toTimelineLive(live, queued, agent);
  }

  snapshot(view: SourceView, after?: number): Extract<TimelineEvent, { type: "snapshot" }> {
    this.#newest = newestId(view);
    this.#live = this.#readLive(view);
    const event: Extract<TimelineEvent, { type: "snapshot" }> = {
      type: "snapshot",
      entries: toTimelineEntries(view.entries),
      live: this.#live,
    };
    if (after !== undefined && view.before === after) {
      event.after = after;
    } else if (view.before !== undefined) {
      event.earlier = view.before;
    }
    return event;
  }

  next(view: SourceView): TimelineEvent | undefined {
    if (view.before !== undefined && view.before > this.#newest) {
      return this.snapshot(view);
    }
    const newest = newestId(view);
    const entries =
      newest > this.#newest
        ? toTimelineEntries(view.entries.filter((entry) => entry.id > this.#newest))
        : [];
    this.#newest = newest;
    const live = this.#readLive(view);
    const appends = liveAppends(this.#live, live, this.#argumentDeltas);
    this.#live = live;
    const event: Extract<TimelineEvent, { type: "update" }> = { type: "update" };
    if (entries.length > 0) {
      event.entries = entries;
    }
    if (appends === undefined) {
      event.live = live;
    } else if (appends.length > 0) {
      event.append = appends;
    }
    return entries.length > 0 || event.live !== undefined || event.append !== undefined
      ? event
      : undefined;
  }
}

function newestId(view: SourceView): number {
  return view.entries.at(-1)?.id ?? view.before ?? -1;
}

/** The text added between two live states, or `undefined` when anything else changed too. */
export function liveAppends(
  before: TimelineLive,
  after: TimelineLive,
  argumentDeltas = false,
): Array<TimelineAppend> | undefined {
  const { partial, tools, ...metadata } = after;
  const { partial: oldPartial, tools: oldTools, ...previous } = before;
  if (
    oldPartial.length !== partial.length ||
    oldTools.length !== tools.length ||
    !isDeepStrictEqual(previous, metadata)
  ) {
    return undefined;
  }
  const appends: Array<TimelineAppend> = [];
  for (const [index, part] of partial.entries()) {
    const old = oldPartial[index];
    if (part.type === "text" || part.type === "thinking") {
      if (old?.type !== part.type || !part.text.startsWith(old.text)) {
        return undefined;
      }
      if (part.text.length > old.text.length) {
        appends.push({ to: "partial", index, text: part.text.slice(old.text.length) });
      }
    } else if (part.type === "tool_call" && old?.type === "tool_call") {
      if (old.callId !== part.callId || old.name !== part.name || old.clipped !== part.clipped) {
        return undefined;
      }
      const keys = Object.keys(part.arguments);
      if (!isDeepStrictEqual(keys, Object.keys(old.arguments))) {
        return undefined;
      }
      for (const key of keys) {
        const was = old.arguments[key];
        const now = part.arguments[key];
        if (was === undefined || now === undefined || !now.startsWith(was)) {
          return undefined;
        }
        if (now.length > was.length) {
          if (!argumentDeltas) {
            return undefined;
          }
          appends.push({ to: "argument", index, key, text: now.slice(was.length) });
        }
      }
    } else if (!isDeepStrictEqual(old, part)) {
      return undefined;
    }
  }
  let appendingOutput = false;
  for (const [index, tool] of tools.entries()) {
    const old = oldTools[index];
    if (
      old?.callId !== tool.callId ||
      old.name !== tool.name ||
      old.status !== tool.status ||
      old.startedAt !== tool.startedAt ||
      old.printedAt !== tool.printedAt ||
      !tool.output.startsWith(old.output)
    ) {
      return undefined;
    }
    if (tool.output.length > old.output.length) {
      if (
        !appendingOutput &&
        tools.length > 1 &&
        new Set(tools.map((one) => one.callId)).size !== tools.length
      ) {
        return undefined;
      }
      appendingOutput = true;
      appends.push({
        to: "tool",
        callId: tool.callId,
        text: tool.output.slice(old.output.length),
      });
    }
  }
  return appends;
}

function userParts(
  content:
    | string
    | ReadonlyArray<{ type: "text"; text: string } | { type: "image"; mimeType: string }>,
): Array<TimelinePart> {
  return typeof content === "string"
    ? [{ type: "text", text: content }]
    : contentParts(content, whole);
}

function contentParts(content: Content, clip: Clip): Array<TimelinePart> {
  return content.map((part): TimelinePart => {
    if (part.type === "text") {
      return { type: "text", text: part.text };
    }
    if (part.type === "thinking") {
      return { type: "thinking", text: part.thinking };
    }
    if (part.type === "image") {
      return { type: "image", mimeType: part.mimeType };
    }
    const call: Extract<TimelinePart, { type: "tool_call" }> = {
      type: "tool_call",
      callId: part.id,
      name: part.name,
      arguments: {},
    };
    call.arguments = clipArguments(part.arguments, (text) => {
      const short = clip(text);
      if (short !== text) {
        call.clipped = true;
      }
      return short;
    });
    return call;
  });
}

function clipArguments(value: unknown, clip: Clip): { [key: string]: string } {
  if (!isJsonObject(value)) {
    return {};
  }
  return Object.fromEntries(
    Object.entries(value).map(([key, item]) => [
      key,
      clip(typeof item === "string" ? item : JSON.stringify(item)),
    ]),
  );
}

function plainText(content: ReadonlyArray<{ type: string; text?: string }>): string {
  return content.map((part) => (part.text === undefined ? `[${part.type}]` : part.text)).join("\n");
}
