/**
 * Wire format of an agent's timeline (`GET /agents/:id/stream` and `/entries`) and the client half that reads it.
 * No imports: `clients/pi-roam/shared/timeline.ts` is a byte-for-byte copy, because Pi Roam plugins cannot import files
 * outside their own folder (`npm run check:clients` compares the two).
 */

/** A file sent with a message; `GET /files/:id` has it. */
export type TimelineFile = {
  id: string;
  name: string;
  contentType: string;
  size: number;
  note?: string;
  /** Of a picture or a recording, in pixels, when the Worker could tell. */
  width?: number;
  height?: number;
};

/** Something a step provably did, such as `pushed` `main`; a failed check has the tone `error`. */
export type StepOutcome = {
  verb: string;
  data: Array<{ text: string; href?: string }>;
  tone: "success" | "warning" | "text" | "error";
};

/** A call that a script (`codemode`) made, whose result only the script received. */
export type ScriptCall = {
  callId: string;
  name: string;
  /** As in a `tool_call`, each value shortened. */
  arguments: { [key: string]: string };
  status: "pending" | "running" | "parked" | "done" | "failed" | "stopped";
  durationMs?: number;
  /** Why it failed. */
  error?: string;
};

/** What one line says of a finished step whose result was left out (`?steps=brief`). */
export type StepFacts = {
  /** Characters of the result that the model received. */
  size: number;
  outcomes?: Array<StepOutcome>;
  /** Why it failed, such as `exit 2` or the last line of its error. */
  failure?: string;
  /** Lines that an edit added and removed. */
  diff?: { added: number; removed: number };
  /** Lines of a file that was written. */
  lines?: number;
  /** Calls that a script made. */
  calls?: number;
};

/**
 * With `?steps=brief`, a part whose `brief` is true has only the beginning of its text or arguments, or none of its
 * result; `GET /agents/:id/entries?ids=` has more of it.
 */
export type TimelinePart =
  | { type: "text"; text: string }
  | { type: "thinking"; text: string; brief?: boolean }
  | { type: "image"; mimeType: string }
  | {
      type: "tool_call";
      callId: string;
      name: string;
      /** Text arguments as they are, any other value as JSON. */
      arguments: { [key: string]: string };
      /** One or more arguments were shortened. */
      clipped?: boolean;
      brief?: boolean;
    }
  | {
      type: "tool_result";
      callId: string;
      name: string;
      text: string;
      isError: boolean;
      /** The result text and patch can be shortened independently. */
      clipped?: boolean;
      patchClipped?: boolean;
      brief?: boolean;
      facts?: StepFacts;
      /** Unified patch of a file edit. */
      patch?: string;
      durationMs?: number;
      /** Its pictures; `GET /agents/:id/entries/:entryId/images/:index` has each. */
      images?: Array<number>;
      /** The calls that a script made, in order. With `brief`, only those that the chat shows by themselves. */
      calls?: Array<ScriptCall>;
    };

/** One committed transcript entry. Entries never change; ids ascend. */
export type TimelineEntry = {
  id: number;
  role: "user" | "assistant" | "tool" | "summary" | "reset";
  parts: Array<TimelinePart>;
  /** Who sent a `user` entry, such as `user`, `agent` or `child_result`. */
  source?: string;
  /** The sender’s idempotency key for a user message. */
  messageId?: string;
  author?: string;
  files?: Array<TimelineFile>;
  at?: number;
  model?: string;
  /** Tokens in the context after an `assistant` entry, as its provider counted them. */
  context?: number;
  /** The share of an `assistant` entry's prompt that came from its provider's cache, 0 to 1. */
  cached?: number;
  /** Why an `assistant` entry failed. */
  error?: string;
  /** An `assistant` entry that was interrupted while it was written, by a stop or a restart. */
  cut?: boolean;
  /** Some text was shortened; `GET /agents/:id/entries/:entryId` has all of it. */
  clipped?: boolean;
};

export const isPersonEntry = (entry: TimelineEntry, isHelper: boolean): boolean =>
  entry.role === "user" &&
  (entry.source === undefined || entry.source === "user" || (isHelper && entry.source === "agent"));

export const startsCleanTurn = (entry: TimelineEntry): boolean =>
  isPersonEntry(entry, true) ||
  (entry.role === "user" && (entry.source === "schedule" || entry.source === "webhook"));

export type LiveTool = {
  callId: string;
  name: string;
  /** `parked`: asleep until an approval, a child agent or a timer. */
  status: "pending" | "running" | "parked" | "done";
  output: string;
  /** When a running one began. */
  startedAt?: number;
  /** When it last printed something, as far as anyone looked; missing if it printed nothing. */
  printedAt?: number;
  /** The calls that a script made so far, in order. */
  calls?: Array<ScriptCall>;
};

export type QueuedMessage = {
  source?: string;
  author?: string;
  messageId?: string;
  id: number;
  text: string;
  steer: boolean;
  files?: Array<TimelineFile>;
};

/** What is happening now and is not in an entry yet. */
export type TimelineLive = {
  busy: boolean;
  /** The answer being written. */
  partial: Array<TimelinePart>;
  tools: Array<LiveTool>;
  queued: Array<QueuedMessage>;
  compacting: boolean;
  /** Why the latest compaction failed, if requested by the owner and not since superseded. */
  compactionFailure?: string;
  /** The `provider/model` and thinking level the next request uses. */
  model?: string;
  thinking?: string;
  speed?: "standard" | "fast" | "ultrafast";
  retry?: { at: number; error: string };
  /** Why the last run ended without an answer. */
  failure?: { reason: string; detail?: string };
};

/**
 * Text added to the end of a streamed part, argument (`/stream?deltas=1`) or running tool output, or a script's calls
 * that are new or changed.
 */
export type TimelineAppend =
  | { to: "partial"; index: number; text: string }
  | { to: "argument"; index: number; key: string; text: string }
  | { to: "tool"; callId: string; text: string }
  | { to: "calls"; callId: string; calls: Array<ScriptCall> };

/** A hidden stretch of entries strictly inside a turn whose prompt is shown above it (`(after, through]`). */
export type TimelineGap = { after: number; through: number };

export type TimelineEvent =
  | {
      type: "snapshot";
      /** Build that projected the committed entries. A new build can interpret old records differently. */
      revision?: string;
      /** A resume contains just the entries after this one, and a complete replacement for live state. */
      after?: number;
      entries: Array<TimelineEntry>;
      /** Newest entry older than `entries`; pass it as `through` to `GET /agents/:id/entries`. */
      earlier?: number;
      /** First message from a person (or parent agent for a helper), when older than `entries`. */
      opening?: TimelineEntry;
      /** Message from a person (or parent agent) that prompted the cut-off turn starting `entries`. */
      prompt?: TimelineEntry;
      /** Newest visible entry older than `prompt`, when history exists before it. */
      beforePrompt?: number;
      live: TimelineLive;
    }
  | {
      type: "update";
      entries?: Array<TimelineEntry>;
      live?: TimelineLive;
      append?: Array<TimelineAppend>;
    };

export type TimelinePage = {
  entries: Array<TimelineEntry>;
  earlier?: number;
  opening?: TimelineEntry;
  prompt?: TimelineEntry;
  beforePrompt?: number;
};

export type Timeline = {
  revision?: string;
  entries: ReadonlyArray<TimelineEntry>;
  earlier?: number;
  opening?: TimelineEntry;
  prompt?: TimelineEntry;
  beforePrompt?: number;
  live: TimelineLive;
};

export const IDLE: TimelineLive = {
  busy: false,
  partial: [],
  tools: [],
  queued: [],
  compacting: false,
};

export type Known = {
  readonly entries: ReadonlyArray<TimelineEntry>;
  readonly earlier?: number | undefined;
  readonly opening?: TimelineEntry | undefined;
  readonly prompt?: TimelineEntry | undefined;
  readonly beforePrompt?: number | undefined;
  readonly gaps?: ReadonlyArray<TimelineGap> | undefined;
};

export function joinKnown(known: Known | undefined, feed: Known, coveredThrough?: number): Known {
  const through = feed.earlier;
  if (
    known === undefined ||
    through === undefined ||
    (known.earlier !== undefined && known.earlier >= through) ||
    Math.max(known.entries.at(-1)?.id ?? -1, coveredThrough ?? -1) < through
  ) {
    return feed;
  }
  const older = known.entries.filter((entry) => entry.id <= through);
  const context = older.length === 0 ? feed : known;
  const gaps = [
    ...(known.gaps ?? []).flatMap((gap) =>
      gap.after >= through ? [] : [{ after: gap.after, through: Math.min(through, gap.through) }],
    ),
    ...(feed.gaps ?? []),
  ];
  return {
    entries: [...older, ...feed.entries],
    ...(known.earlier !== undefined && { earlier: known.earlier }),
    ...(context.opening !== undefined && { opening: context.opening }),
    ...(context.prompt !== undefined && { prompt: context.prompt }),
    ...(context.beforePrompt !== undefined && { beforePrompt: context.beforePrompt }),
    ...(gaps.length > 0 && { gaps }),
  };
}

export function applyTimelineEvent(
  current: Timeline | undefined,
  event: TimelineEvent,
): Timeline | undefined {
  if (event.type === "snapshot") {
    if (event.after !== undefined) {
      if (
        current === undefined ||
        event.revision === undefined ||
        current.revision !== event.revision ||
        current.entries.at(-1)?.id !== event.after
      ) {
        return undefined;
      }
      return {
        ...current,
        entries:
          event.entries.length === 0 ? current.entries : [...current.entries, ...event.entries],
        live: event.live,
      };
    }
    const known = joinKnown(current?.revision === event.revision ? current : undefined, event);
    return {
      entries: known.entries,
      ...(known.earlier !== undefined && { earlier: known.earlier }),
      ...(known.opening !== undefined && { opening: known.opening }),
      ...(known.prompt !== undefined && { prompt: known.prompt }),
      ...(known.beforePrompt !== undefined && { beforePrompt: known.beforePrompt }),
      ...(event.revision !== undefined && { revision: event.revision }),
      live: event.live,
    };
  }
  if (current === undefined) {
    return undefined;
  }
  const newest = current.entries.at(-1)?.id ?? -1;
  const added = (event.entries ?? []).filter((entry) => entry.id > newest);
  const next = {
    ...current,
    entries: added.length === 0 ? current.entries : [...current.entries, ...added],
    live: (event.append ?? []).reduce(appendToLive, event.live ?? current.live),
  };
  if (current.entries.length === 0 && current.prompt && added[0] && startsCleanTurn(added[0])) {
    next.opening ??= current.prompt;
    delete next.prompt;
    delete next.beforePrompt;
  }
  return next;
}

function withCalls(
  before: ReadonlyArray<ScriptCall>,
  changed: ReadonlyArray<ScriptCall>,
): Array<ScriptCall> {
  const newest = new Map(changed.map((call) => [call.callId, call]));
  const known = new Set(before.map(({ callId }) => callId));
  return [
    ...before.map((call) => newest.get(call.callId) ?? call),
    ...changed.filter(({ callId }) => !known.has(callId)),
  ];
}

function appendToLive(live: TimelineLive, append: TimelineAppend): TimelineLive {
  if (append.to === "calls") {
    return {
      ...live,
      tools: live.tools.map((tool) =>
        tool.callId === append.callId
          ? { ...tool, calls: withCalls(tool.calls ?? [], append.calls) }
          : tool,
      ),
    };
  }
  if (append.to === "tool") {
    return {
      ...live,
      tools: live.tools.map((tool) =>
        tool.callId === append.callId ? { ...tool, output: tool.output + append.text } : tool,
      ),
    };
  }
  return {
    ...live,
    partial: live.partial.map((part, index) => {
      if (index !== append.index) {
        return part;
      }
      if (append.to === "argument") {
        if (part.type !== "tool_call" || !Object.hasOwn(part.arguments, append.key)) {
          return part;
        }
        const value = part.arguments[append.key] ?? "";
        return { ...part, arguments: { ...part.arguments, [append.key]: value + append.text } };
      }
      return part.type === "text" || part.type === "thinking"
        ? { ...part, text: part.text + append.text }
        : part;
    }),
  };
}

export async function* readTimelineEvents(
  body: ReadableStream<Uint8Array>,
): AsyncGenerator<TimelineEvent, void, undefined> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) {
        return;
      }
      buffer += decoder.decode(value, { stream: true });
      let end = buffer.indexOf("\n\n");
      while (end !== -1) {
        const data = buffer
          .slice(0, end)
          .split("\n")
          .filter((line) => line.startsWith("data: "))
          .map((line) => line.slice("data: ".length))
          .join("\n");
        buffer = buffer.slice(end + 2);
        if (data !== "") {
          const event: unknown = JSON.parse(data);
          if (!isTimelineEvent(event)) {
            throw new Error("The Worker sent an unknown timeline event");
          }
          yield event;
        }
        end = buffer.indexOf("\n\n");
      }
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
}

function isTimelineEvent(value: unknown): value is TimelineEvent {
  if (typeof value !== "object" || value === null || !("type" in value)) {
    return false;
  }
  if (value.type === "snapshot") {
    return "entries" in value && Array.isArray(value.entries) && "live" in value;
  }
  return value.type === "update";
}
