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
import {
  isDeclined,
  isStopped,
  READ_RESULTS,
  READS_ARGUMENTS,
  SHOWN_CALLS,
  writtenBy,
} from "../clients/pi-roam/shared/chat-model.ts";
import { checkerOf } from "./last-exchange";
import type { SelectedModel } from "./models";
import { isJsonObject } from "./parse";
import { picturesOf, withoutSender } from "./pi-session/input";
import { explainRunFailure, withoutFileList } from "./protocol";
import { stepFacts } from "./step-facts.ts";
import type { StepCall } from "./step-facts.ts";
import { CODEMODE, liveCallsOf, scriptCallsIn } from "./script-calls.ts";
import { IDLE } from "./timeline";
import type {
  LiveTool,
  QueuedMessage,
  ScriptCall,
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
// agent-default (not a user rule): 2027-01-02 — longest thought, argument or result sent along with a step’s line.
const BRIEF_TEXT = 300;

/** How much of each step a timeline has: a line's worth, its beginning and end, or everything. */
export type StepDetail = "brief" | "clipped" | "whole";

export const readStepDetail = (params: URLSearchParams): StepDetail =>
  params.get("steps") === "brief" ? "brief" : "clipped";

type SourceEntry = Pick<EntryRecord, "kind" | "model" | "data"> & { readonly id: number };
type SourceView = Pick<ConversationView, "docs"> & {
  readonly entries: ReadonlyArray<SourceEntry>;
  readonly before?: number;
};

export type TimelineCursor = { from: EntryId; revision: string };

// agent-default (not a user rule): 2027-01-02 — entries read in one request; a page of a chat has 50.
const MOST_IDS = 100;

export function readEntryIds(params: URLSearchParams): Array<number> | undefined {
  const named = new Set((params.get("ids") ?? "").split(","));
  const ids = [...named].flatMap((text) =>
    /^[1-9]\d*$/.test(text) && isEntryId(Number(text)) ? [Number(text)] : [],
  );
  return ids.length === named.size && ids.length <= MOST_IDS ? ids : undefined;
}

function isEntryId(id: number): id is EntryId {
  return Number.isSafeInteger(id) && id > 0;
}

export function readTimelineCursor(params: URLSearchParams): TimelineCursor | undefined {
  const after = params.get("after");
  const revision = params.get("revision");
  if (!revision || !after || !/^[1-9]\d*$/.test(after)) {
    return undefined;
  }
  const from = Number(after) + 1;
  return isEntryId(from) ? { from, revision } : undefined;
}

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

function shorten(text: string): string {
  if (text.length <= MAX_TEXT) {
    return text;
  }
  const half = MAX_TEXT / 2;
  const first = head(text, half);
  const last = tail(text, half);
  return `${first}\n… ${text.length - first.length - last.length} characters left out …\n${last}`;
}

type Calls = ReadonlyMap<string, StepCall>;

function callsIn(entries: ReadonlyArray<SourceEntry>): Calls {
  const calls = new Map<string, StepCall>();
  for (const { model } of entries) {
    for (const message of model ?? []) {
      if (message.role !== "assistant") {
        continue;
      }
      for (const part of message.content) {
        if (part.type === "toolCall") {
          calls.set(part.id, {
            name: part.name,
            arguments: isJsonObject(part.arguments) ? part.arguments : {},
          });
        }
      }
    }
  }
  return calls;
}

type ResultPart = Extract<TimelinePart, { type: "tool_result" }>;

function resultPart(part: ResultPart, detail: StepDetail, call: StepCall | undefined): ResultPart {
  const { name, text, patch, isError } = part;
  if (detail === "whole") {
    return part;
  }
  if (detail === "clipped") {
    return shortenedResult(part);
  }
  const facts = stepFacts(call, name, part);
  if (part.calls !== undefined) {
    const { calls, ...rest } = part;
    const shown = calls.filter((one) => SHOWN_CALLS.has(one.name));
    return {
      ...rest,
      text: "",
      brief: true,
      facts: { ...facts, calls: calls.length },
      ...(shown.length > 0 && { calls: shown }),
    };
  }
  if (READ_RESULTS.has(name) || (isError && isDeclined(text))) {
    return { ...shortenedResult(part), facts };
  }
  const isShort = text.length <= BRIEF_TEXT && (patch?.length ?? 0) <= BRIEF_TEXT;
  return isShort
    ? { ...part, facts }
    : {
        ...part,
        text: isError && isStopped(text) ? tail(text, BRIEF_TEXT) : "",
        ...(patch !== undefined && { patch: "" }),
        brief: true,
        facts,
      };
}

function shortenedResult(part: ResultPart): ResultPart {
  const text = shorten(part.text);
  const patch = part.patch === undefined ? undefined : shorten(part.patch);
  return {
    ...part,
    text,
    ...(text !== part.text && { clipped: true }),
    ...(patch !== undefined && { patch }),
    ...(patch !== part.patch && { patchClipped: true }),
  };
}

const NO_CALLS: Calls = new Map();

export function toTimelineEntry(
  entry: SourceEntry,
  detail: StepDetail = "clipped",
  calls = NO_CALLS,
): TimelineEntry | undefined {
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
      result.parts.push(...contentParts(message.content, detail));
    } else if (message.role === "toolResult") {
      result.role = "tool";
      result.at = message.timestamp;
      const text = plainText(message.content);
      const details: unknown = message.details;
      const patch =
        isJsonObject(details) && typeof details["patch"] === "string"
          ? details["patch"]
          : undefined;
      const scriptCalls =
        message.toolName === CODEMODE ? scriptCallsIn(details, message.toolCallId) : [];
      const part = resultPart(
        {
          type: "tool_result",
          callId: message.toolCallId,
          name: message.toolName,
          text,
          isError: message.isError,
          ...(patch !== undefined && { patch }),
          ...(scriptCalls.length > 0 && { calls: scriptCalls }),
        },
        detail,
        calls.get(message.toolCallId),
      );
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

/** `around` has the calls whose results are among `entries`, when those don't. */
export function toTimelineEntries(
  entries: ReadonlyArray<SourceEntry>,
  detail: StepDetail = "clipped",
  around = entries,
): Array<TimelineEntry> {
  const calls = detail === "brief" ? callsIn(around) : NO_CALLS;
  return entries.flatMap((entry) => toTimelineEntry(entry, detail, calls) ?? []);
}

export function toTimelinePage(
  entries: ReadonlyArray<SourceEntry>,
  size: number,
  detail: StepDetail = "clipped",
): TimelinePage {
  const page: TimelinePage = {
    entries: toTimelineEntries(entries.slice(0, size).reverse(), detail, entries),
  };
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
    partial: contentParts(live?.generation?.message?.content ?? [], "clipped"),
    tools: (live?.tools ?? []).map((slot) => toLiveTool(slot, live?.nestedTools)),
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

export type UnreadMessage = { text: string; files: Array<TimelineFile> };

export function toUnread(text: string, data: JsonObject): UnreadMessage {
  const files = filesOf({ kind: "cloud.withdrawn", data });
  const author = typeof data["author"] === "string" ? data["author"] : undefined;
  return { text: writtenBy(author, files.length === 0 ? text : withoutFileList(text)), files };
}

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

function toLiveTool(
  slot: NonNullable<LiveState["tools"]>[number],
  nested: LiveState["nestedTools"],
): LiveTool {
  const calls = slot.name === CODEMODE ? liveCallsOf(nested ?? [], slot.callId) : [];
  return {
    callId: slot.callId,
    name: slot.name,
    status: slot.status === "sleeping" || slot.status === "waiting" ? "parked" : slot.status,
    output: shorten(slot.output ?? ""),
    ...(calls.length > 0 && { calls }),
  };
}

export class TimelineFeed {
  #newest = -1;
  #live: TimelineLive = IDLE;
  #inbox: InboxState | undefined;
  readonly #argumentDeltas: boolean;
  readonly #detail: StepDetail;

  constructor(argumentDeltas = false, detail: StepDetail = "clipped") {
    this.#argumentDeltas = argumentDeltas;
    this.#detail = detail;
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
      entries: toTimelineEntries(view.entries, this.#detail),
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
        ? toTimelineEntries(
            view.entries.filter((entry) => entry.id > this.#newest),
            this.#detail,
            view.entries,
          )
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

/** The calls that are new or changed, or `undefined` when `after` is not `before` with such. */
function changedCalls(
  before: ReadonlyArray<ScriptCall>,
  after: ReadonlyArray<ScriptCall>,
): Array<ScriptCall> | undefined {
  return before.every(({ callId }, index) => after[index]?.callId === callId)
    ? after.filter((call, index) => !isDeepStrictEqual(before[index], call))
    : undefined;
}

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
    const calls = changedCalls(old.calls ?? [], tool.calls ?? []);
    if (calls === undefined) {
      return undefined;
    }
    if (calls.length > 0) {
      appends.push({ to: "calls", callId: tool.callId, calls });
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
    : contentParts(content, "whole");
}

function contentParts(content: Content, detail: StepDetail): Array<TimelinePart> {
  return content.map((part): TimelinePart => {
    if (part.type === "text") {
      return { type: "text", text: part.text };
    }
    if (part.type === "thinking") {
      const text = detail === "brief" ? head(part.thinking, BRIEF_TEXT) : part.thinking;
      return { type: "thinking", text, ...(text !== part.thinking && { brief: true }) };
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
    if (detail === "whole") {
      call.arguments = clipArguments(part.arguments, (text) => text);
      return call;
    }
    const isBrief = detail === "brief" && !READS_ARGUMENTS.has(part.name);
    call.arguments = clipArguments(part.arguments, (text) => {
      const short = isBrief ? head(text, BRIEF_TEXT) : shorten(text);
      if (short !== text) {
        call[isBrief ? "brief" : "clipped"] = true;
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
