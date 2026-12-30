import { createHash } from "node:crypto";
import type { Context } from "@earendil-works/chord/context";
import type {
  Api,
  ImageContent,
  Message,
  Model,
  Provider,
  TextContent,
  TranscriptContext,
} from "@earendil-works/pi-ai";
import { defineExtension, defineTool, hook, LiveDoc, ToolTask } from "@earendil-works/pi-durable";
import type {
  ConversationId,
  Cursor,
  EntryId,
  EntryQuery,
  EntryRecord,
  Extension,
  Page,
  Storage,
  ToolExecutionApi,
  ToolExecutionResult,
  ToolRegistration,
} from "@earendil-works/pi-durable";
import { getOrThrow } from "@earendil-works/pi-durable/env";
import { DEFAULT_IMAGE_LIMITS, imageLimits } from "@earendil-works/pi-durable/tools";
import { int, obj, str } from "@earendil-works/pi-schema";

import { codexAudio, takesAudio } from "./audio";
import { SAVE_ATTACHMENTS } from "./gmail-attachments";
import { formatError, isJsonObject, parseJsonObject } from "./parse";
import prepare from "./read-image.py?raw";
import { picturesOf } from "./pi-session/input";

type Content = TextContent | ImageContent;

/** Its client takes no `fetch` that could put images in as a request is sent, so its transcripts have to hold them. */
const INLINE_ONLY = "amazon-bedrock";

/** The most images one request may carry: how many, and their base64 characters together. */
export type ImageLimits = { count: number; size: number };

export function requestLimits(model: Pick<Model<Api>, "provider" | "contextWindow">): ImageLimits {
  if (model.provider === "anthropic") {
    // Anthropic takes 128 MB, with 600 images, or 100 for models with a 200k context window. Cloudflare limits a
    // request from a Durable Object to 100 MiB, so 90 MB leaves about 15 MB for text.
    return { count: model.contextWindow > 200_000 ? 600 : 100, size: 90_000_000 };
  }
  if (model.provider === INLINE_ONLY) {
    // https://docs.aws.amazon.com/bedrock/latest/userguide/conversation-inference-supported-models-features.html
    // agent-default (not a user rule): 2026-12-29 — the size, as these are all in memory at once, several times over.
    return { count: 20, size: 8_000_000 };
  }
  // agent-default (not a user rule): 2026-12-22 — other providers' limits vary; most take at least 20 MB.
  return { count: 100, size: 16_000_000 };
}

// agent-default (not a user rule): 2026-12-22 — entries read at a time, as older ones may hold megabytes of images.
const SCAN_PAGE = 4;
/** Durable Object SQLite limits a value to 2 MB. A multiple of 4, so each piece of base64 decodes on its own. */
const CHUNK = 1_000_000;

/** Keeps image data, as base64, outside the transcript. Saving under an id that exists changes nothing. */
export type ImageStore = {
  save(id: string, data: string): void;
  /** The image in pieces, each read when asked for; none when it is not stored. */
  read(id: string): Iterable<string>;
};

/** A stored piece of an image, in the order pieces are kept. */
export type ChunkKey = { imageId: string; seq: number };

type ChunkStorage = {
  sql: {
    exec(
      query: string,
      ...bindings: Array<SqlStorageValue | Uint8Array>
    ): { toArray(): Array<Record<string, SqlStorageValue | Uint8Array>> };
  };
  transactionSync<T>(closure: () => T): T;
};

/** The bytes a piece of base64 stands for, when encoding them gives that piece back exactly; else the piece itself. */
function packed(piece: string): Uint8Array | string {
  const bytes = Buffer.from(piece, "base64");
  return bytes.toString("base64") === piece ? new Uint8Array(bytes) : piece;
}

function unpacked(value: SqlStorageValue | Uint8Array): string {
  if (typeof value === "string") {
    return value;
  }
  if (ArrayBuffer.isView(value)) {
    return Buffer.from(value.buffer, value.byteOffset, value.byteLength).toString("base64");
  }
  if (typeof value === "object" && value !== null) {
    return Buffer.from(value).toString("base64");
  }
  throw new Error("A stored image piece is neither text nor bytes");
}

/** Keeps each piece as its bytes, a quarter smaller than its base64; pieces from before are base64 text. */
export class SqlImageStore implements ImageStore {
  readonly #storage: ChunkStorage;

  constructor(storage: ChunkStorage) {
    this.#storage = storage;
    storage.sql.exec(
      `CREATE TABLE IF NOT EXISTS image_chunks (
         image_id TEXT NOT NULL, seq INTEGER NOT NULL, data TEXT NOT NULL, PRIMARY KEY (image_id, seq)
       ) WITHOUT ROWID`,
    );
  }

  save(id: string, data: string): void {
    this.#storage.transactionSync(() => {
      for (let seq = 0; seq * CHUNK < data.length; seq++) {
        this.#storage.sql.exec(
          "INSERT OR IGNORE INTO image_chunks (image_id, seq, data) VALUES (?, ?, ?)",
          id,
          seq,
          packed(data.slice(seq * CHUNK, (seq + 1) * CHUNK)),
        );
      }
    });
  }

  *read(id: string): Iterable<string> {
    for (let seq = 0; ; seq++) {
      const [chunk] = this.#storage.sql
        .exec("SELECT data FROM image_chunks WHERE image_id = ? AND seq = ?", id, seq)
        .toArray();
      if (chunk?.["data"] === undefined) {
        return;
      }
      yield unpacked(chunk["data"]);
    }
  }

  /**
   * Keeps up to `limit` pieces still held as base64 text, after `after`, as bytes. Answers the last piece it looked at,
   * from which to go on, or `undefined` once none is left.
   */
  pack(limit: number, after: ChunkKey | undefined): ChunkKey | undefined {
    return this.#storage.transactionSync(() => {
      const rows = this.#storage.sql
        .exec(
          `SELECT image_id, seq FROM image_chunks
           WHERE typeof(data) = 'text' AND (image_id, seq) > (?, ?) ORDER BY image_id, seq LIMIT ?`,
          after?.imageId ?? "",
          after?.seq ?? -1,
          limit,
        )
        .toArray();
      let last: ChunkKey | undefined;
      for (const { image_id: imageId, seq } of rows) {
        if (typeof imageId !== "string" || typeof seq !== "number") {
          continue;
        }
        last = { imageId, seq };
        const [row] = this.#storage.sql
          .exec("SELECT data FROM image_chunks WHERE image_id = ? AND seq = ?", imageId, seq)
          .toArray();
        const data = row?.["data"];
        if (typeof data !== "string") {
          continue;
        }
        const bytes = packed(data);
        if (typeof bytes !== "string") {
          this.#storage.sql.exec(
            "UPDATE image_chunks SET data = ? WHERE image_id = ? AND seq = ?",
            bytes,
            imageId,
            seq,
          );
        }
      }
      return rows.length < limit ? undefined : last;
    });
  }
}

type StoredRef = { id: string; size: number };

const REF = /^stored:([0-9a-f]{16}):(\d+)$/;

/** The stored image an image block's `data` stands for; `undefined` when it holds the image itself. */
function parseRef(data: string): StoredRef | undefined {
  const [, id, size] = (data.length < 64 && REF.exec(data)) || [];
  return id === undefined || size === undefined ? undefined : { id, size: Number(size) };
}

export function storedBlock(image: ImageContent, store: ImageStore): ImageContent {
  const hash = createHash("sha256");
  for (let i = 0; i < image.data.length; i += CHUNK) {
    hash.update(image.data.slice(i, i + CHUNK));
  }
  const id = hash.digest("hex").slice(0, 16);
  store.save(id, image.data);
  return { ...image, data: `stored:${id}:${image.data.length}` };
}

/** `content` with each image moved to `store`; `content` itself when it holds none. */
function storeImages<T extends Content>(
  content: ReadonlyArray<T>,
  store: ImageStore,
): ReadonlyArray<T | ImageContent> {
  const result: Array<T | ImageContent> = [];
  let changed = false;
  for (const block of content) {
    if (block.type !== "image" || parseRef(block.data) !== undefined) {
      result.push(block);
      continue;
    }
    result.push(storedBlock(block, store));
    changed = true;
  }
  return changed ? result : content;
}

async function storeEntryImages(entry: EntryRecord, store: ImageStore): Promise<EntryRecord> {
  if (entry.model === undefined) {
    return entry;
  }
  const model: Array<Message> = [];
  let changed = false;
  for (const message of entry.model) {
    if (
      (message.role !== "user" && message.role !== "toolResult") ||
      typeof message.content === "string"
    ) {
      model.push(message);
      continue;
    }
    const content = storeImages(message.content, store);
    changed ||= content !== message.content;
    model.push(content === message.content ? message : { ...message, content: [...content] });
  }
  return changed ? { ...entry, model } : entry;
}

/**
 * `storage`, reading transcript entries a few at a time and moving any image they still hold to `store`. Agents from
 * before images were stored apart have them in their entries, more than fits in memory at once.
 */
export function withStoredImages(storage: Storage, store: ImageStore): Storage {
  type Found = Awaited<ReturnType<Storage["entry"]>>;
  const lean = async (found: Found): Promise<Found> =>
    found && { ...found, entry: await storeEntryImages(found.entry, store) };
  function entry(id: EntryId, context: Context): Promise<Found>;
  function entry(conversationId: ConversationId, id: EntryId, context: Context): Promise<Found>;
  async function entry(
    ...args: [EntryId, Context] | [ConversationId, EntryId, Context]
  ): Promise<Found> {
    return lean(await (args.length === 2 ? storage.entry(...args) : storage.entry(...args)));
  }

  const wrapped: Storage = {
    entry,
    async scanEntries(
      query: EntryQuery,
      limit: number,
      cursor: Cursor | undefined,
      context: Context,
    ): Promise<Page<EntryRecord, Cursor>> {
      const items: Array<EntryRecord> = [];
      let next = cursor;
      do {
        const size = Math.min(SCAN_PAGE, limit - items.length);
        const page = await storage.scanEntries(query, size, next, context);
        for (const item of page.items) {
          items.push(await storeEntryImages(item, store));
        }
        next = page.next;
      } while (next !== undefined && items.length < limit);
      return next === undefined ? { items } : { items, next };
    },
    async findLatestHeadMarker(conversationId, atOrBeforeEntryId, context) {
      const found = await storage.findLatestHeadMarker(conversationId, atOrBeforeEntryId, context);
      return found && { ...(await storeEntryImages(found, store)), head: found.head };
    },
    commit: (batches, receive, context) => storage.commit(batches, receive, context),
    mintId: () => storage.mintId(),
    conversation: (id, context) => storage.conversation(id, context),
    scanConversations: (query, limit, cursor, context) =>
      storage.scanConversations(query, limit, cursor, context),
    task: (id, context) => storage.task(id, context),
    scanTasks: (query, limit, cursor, context) => storage.scanTasks(query, limit, cursor, context),
    submission: (id, context) => storage.submission(id, context),
    scanSubmissions: (query, limit, cursor, context) =>
      storage.scanSubmissions(query, limit, cursor, context),
    submissionByRequest: (conversationId, requestId, context) =>
      storage.submissionByRequest(conversationId, requestId, context),
    findDocument: (address, at, context) => storage.findDocument(address, at, context),
    document: (id, at, context) => storage.document(id, at, context),
    scanDocuments: (query, limit, cursor, context) =>
      storage.scanDocuments(query, limit, cursor, context),
    close: (context) => storage.close(context),
  };
  if (storage.publishing !== undefined) {
    wrapped.publishing = (publish, context) => storage.publishing?.(publish, context);
  }
  return wrapped;
}

/** Which images of a request to leave out: the oldest `leftOut`, of which the model saw those in `seen` before. */
export type ImageWindow = { leftOut: number; seen: ReadonlySet<number> };

/**
 * Fits a transcript's images into requests. `steps` holds the sizes of the images before each answer of the model, and
 * last those it has not answered yet. What an earlier request left out follows from the images before it alone, so the
 * start of a request, and the provider's prompt cache, only changes when a limit is passed again: then half goes.
 */
export function fitImages(
  steps: ReadonlyArray<ReadonlyArray<number>>,
  limits: ImageLimits,
): ImageWindow {
  const sizes: Array<number> = [];
  const seen = new Set<number>();
  let leftOut = 0;
  let attached = 0;
  for (const [step, added] of steps.entries()) {
    for (const size of added) {
      sizes.push(size);
      attached += size;
      if (attached > limits.size || sizes.length - leftOut > limits.count) {
        while (attached > limits.size / 2 || sizes.length - leftOut > limits.count / 2) {
          attached -= sizes[leftOut] ?? 0;
          leftOut++;
        }
      }
    }
    if (step < steps.length - 1) {
      for (
        let index = Math.max(leftOut, sizes.length - added.length);
        index < sizes.length;
        index++
      ) {
        seen.add(index);
      }
    }
  }
  return { leftOut, seen };
}

type ImageMessage = Extract<Message, { role: "user" | "toolResult" }> & { content: Array<Content> };

function holdsBlocks(message: Message): message is ImageMessage {
  return (
    (message.role === "user" || message.role === "toolResult") &&
    typeof message.content !== "string"
  );
}

/** `messages` with a note in place of each image that is over `limits`. */
function leaveOutImages(
  messages: ReadonlyArray<Message>,
  limits: ImageLimits,
  audio: boolean,
): Array<Message> {
  const steps: Array<Array<number>> = [[]];
  let audioSize = 0;
  for (const message of messages) {
    if (message.role === "assistant") {
      steps.push([]);
    } else if (holdsBlocks(message)) {
      for (const block of message.content) {
        if (block.type === "image") {
          const size = parseRef(block.data)?.size ?? block.data.length;
          if (block.mimeType.startsWith("audio/")) {
            audioSize += size;
          } else {
            steps.at(-1)?.push(size);
          }
        }
      }
    }
  }
  const { leftOut, seen } = fitImages(steps, limits);
  // agent-default (not a user rule): 2026-12-26 — leave room for images and text under the 100 MiB DO request limit.
  const maxAudioSize = 70_000_000;
  let next = 0;
  const attach = (block: Content): Content => {
    if (block.type !== "image") {
      return block;
    }
    if (block.mimeType.startsWith("audio/")) {
      if (!audio) {
        return { type: "text", text: "[Audio omitted: this model does not accept audio.]" };
      }
      if (audioSize <= maxAudioSize) {
        return block;
      }
      audioSize -= parseRef(block.data)?.size ?? block.data.length;
      return {
        type: "text",
        text: "[Audio omitted to fit the request. Use read_audio to hear it again.]",
      };
    }
    const index = next++;
    const ref = parseRef(block.data);
    return index < leftOut && ref !== undefined
      ? { type: "text", text: leftOutNote(ref.id, seen.has(index)) }
      : block;
  };
  return messages.map((message) =>
    holdsBlocks(message) ? { ...message, content: message.content.map(attach) } : message,
  );
}

function leftOutNote(id: string, seen: boolean): string {
  return seen
    ? `[You saw image ${id} here. It was taken out afterwards to make room for newer images; what you wrote about it at the time was based on the image itself. To look at it again, unchanged, call view_image with id "${id}".]`
    : `[You have not seen image ${id}: too many images arrived in this step to show them all. Call view_image with id "${id}" to look at it, a few images per step.]`;
}

/** An image reference where a request body holds image data: Anthropic's form, Google's, Pi's own, or a data URL. */
const BODY_REF =
  /(?<="type":"base64","media_type":"[a-z0-9/]{1,20}","data":"|"type":"image",(?:"mimeType":"[a-z0-9/]{1,20}",)?"data":"|"inlineData":\{(?:"mimeType":"[a-z0-9/]{1,20}",)?"data":"|"data:[a-z0-9/]{1,20};base64,)stored:([0-9a-f]{16}):(\d+)(?=")/g;

type ExpandedBody = { length: number; chunks: Iterable<Uint8Array> };

/** A request body with the data of its stored images put in, read from `store` as the body is sent. */
export function expandBody(body: string, store: ImageStore): ExpandedBody {
  const encoder = new TextEncoder();
  const parts: Array<Uint8Array | StoredRef> = [];
  let length = 0;
  let end = 0;
  const addText = (text: string) => {
    const bytes = encoder.encode(text);
    parts.push(bytes);
    length += bytes.length;
  };
  for (const match of body.matchAll(BODY_REF)) {
    addText(body.slice(end, match.index));
    end = match.index + match[0].length;
    const ref = parseRef(match[0]);
    if (ref !== undefined) {
      parts.push(ref);
      length += ref.size;
    }
  }
  addText(body.slice(end));
  function* chunks(): Iterable<Uint8Array> {
    for (const part of parts) {
      if (!("id" in part)) {
        yield part;
        continue;
      }
      let sent = 0;
      for (const piece of store.read(part.id)) {
        sent += piece.length;
        yield encoder.encode(piece);
      }
      if (sent !== part.size) {
        throw new Error(`Stored image ${part.id} has ${sent} of ${part.size} characters`);
      }
    }
  }
  return { length, chunks: chunks() };
}

/**
 * `init` with its body as text again. pi-ai's client for a ChatGPT subscription compresses its requests where the
 * runtime can, and image references have to be found in what it wrote.
 */
export function uncompressed(init: RequestInit | undefined): RequestInit | undefined {
  const headers = new Headers(init?.headers);
  const body = init?.body;
  if (!ArrayBuffer.isView(body) || headers.get("content-encoding") !== "zstd") {
    return init;
  }
  // As pi-ai reaches the module, so that a runtime in which it compressed is one in which this reads it.
  const bytes = new Uint8Array(body.buffer, body.byteOffset, body.byteLength);
  const text = process.getBuiltinModule("node:zlib").zstdDecompressSync(bytes).toString("utf8");
  headers.delete("content-encoding");
  return { ...init, headers, body: text };
}

/** `fetch` for model requests, which streams stored images into the body instead of holding them in memory. */
function fetchWithImages(store: ImageStore, send: typeof fetch): typeof fetch {
  return async (input, sent) => {
    const init = uncompressed(sent);
    if (typeof init?.body !== "string" || init.body.search(BODY_REF) === -1) {
      return send(input, sent);
    }
    const { length, chunks } = expandBody(init.body, store);
    const { readable, writable } = new FixedLengthStream(length);
    const written = (async () => {
      const writer = writable.getWriter();
      try {
        for (const chunk of chunks) {
          await writer.write(chunk);
        }
        await writer.close();
      } catch (error: unknown) {
        await writer.abort(error).catch(() => {});
        throw error;
      }
    })();
    // A provider may answer, as with an error, before it has read the whole body; then its answer counts.
    written.catch(() => {});
    return send(input, { ...init, body: readable });
  };
}

function fitContext(model: Model<Api>, context: TranscriptContext): TranscriptContext {
  return {
    ...context,
    messages: leaveOutImages(
      context.messages,
      requestLimits(model),
      takesAudio(model.provider, model.id),
    ),
  };
}

/** `provider`, sending the images its transcripts refer to from `store`. */
export function providerWithImages<TApi extends Api>(
  provider: Provider<TApi>,
  store: ImageStore,
): Provider<TApi> {
  return {
    ...provider,
    streamSimple: (model, context, options) => {
      const media = context.messages.some(
        (message) => holdsBlocks(message) && message.content.some((part) => part.type === "image"),
      );
      if (!media) {
        return provider.streamSimple(model, context, options);
      }
      const fitted = fitContext(model, context);
      if (provider.id === INLINE_ONLY) {
        const messages = fitted.messages.map((message) => withData(message, store));
        return provider.streamSimple(model, { ...fitted, messages }, options);
      }
      const audio =
        takesAudio(model.provider, model.id) &&
        fitted.messages.some(
          (message) =>
            holdsBlocks(message) &&
            message.content.some(
              (part) => part.type === "image" && part.mimeType.startsWith("audio/"),
            ),
        );
      return provider.streamSimple(model, fitted, {
        ...options,
        fetch: fetchWithImages(store, options?.fetch ?? ((input, init) => fetch(input, init))),
        ...(audio && {
          onPayload: async (payload: unknown) =>
            codexAudio((await options?.onPayload?.(payload, model)) ?? payload),
        }),
      });
    },
  };
}

/** Stores the images tools return apart from the transcript, and lets the model look at one again. */
export function imagesExtension(store: ImageStore): Extension {
  return defineExtension({
    name: "stored-images",
    tools: [
      defineTool({
        name: "view_image",
        description:
          "Show an image from earlier in this conversation again, unchanged, by the id in the note that replaced it.",
        parameters: obj({ id: str({ description: "The image id from the note." }) }),
        replay: "safe",
        execute: async ({ id }) => {
          let size = 0;
          let mimeType: string | undefined;
          if (REF.test(`stored:${id}:0`)) {
            for (const piece of store.read(id)) {
              mimeType ??= mimeTypeOf(piece);
              size += piece.length;
            }
          }
          if (mimeType === undefined) {
            return { output: [{ type: "text", text: `No stored image ${id}.` }], isError: true };
          }
          return { output: [{ type: "image", mimeType, data: `stored:${id}:${size}` }] };
        },
      }),
    ],
    hooks: [
      hook(ToolTask, {
        afterTool: async (call, result) => {
          if (call.parent !== undefined || result.output === undefined) {
            return undefined;
          }
          const output = storeImages(result.output, store);
          return output === result.output ? undefined : { ...result, output: [...output] };
        },
      }),
    ],
  });
}

/** The type of a base64 image, from its first bytes: every format providers accept. */
function mimeTypeOf(data: string): string | undefined {
  const signatures = [
    ["iVBORw0KGgo", "image/png"],
    ["/9j/", "image/jpeg"],
    ["R0lGOD", "image/gif"],
    ["UklGR", "image/webp"],
  ] as const;
  return signatures.find(([start]) => data.startsWith(start))?.[1];
}

export function hasAssistantEntry(input: unknown): input is { assistant: EntryId } {
  return isJsonObject(input) && input.kind === "model" && typeof input.assistant === "number";
}

const WRITERS = new Set(["bash", "write", "edit", "read_file_ref"]);
const isWriter = (name: string) => WRITERS.has(name) || name.endsWith(`__${SAVE_ATTACHMENTS.name}`);
const PICTURE = /\.(?:png|jpe?g|gif|webp)$/i;

/** Whether `one` and `other` can name the same file, where either may be a whole path and the other start at a folder. */
function isSameFile(one: string, other: string): boolean {
  const [a, b] = [one, other].map((path) => path.replace(/^(?:\.\/)+/, ""));
  return (
    a !== undefined && b !== undefined && (a === b || a.endsWith(`/${b}`) || b.endsWith(`/${a}`))
  );
}

/**
 * Waits for calls of the same round that write the file at `path`, as Pi starts all calls of a round at once, and models
 * do ask for a file and for a look at it together: commands that name it, and an earlier `write`, `edit` or `read_file_ref` saving it.
 */
export async function waitForWriters(path: string, api: ToolExecutionApi, context: Context) {
  if (api.caller !== "model") {
    return;
  }
  const live = await api.snapshot(LiveDoc, api.conversationId, context);
  const writers = live?.tools?.filter((slot) => WRITERS.has(slot.name) && slot.status !== "done");
  if (!writers?.length) {
    return;
  }
  const message = await api.commit(async (tx) => {
    const input = (await tx.task(api.taskId))?.input;
    return hasAssistantEntry(input) ? (await tx.entry(input.assistant))?.model?.[0] : undefined;
  }, context);
  if (message?.role !== "assistant") {
    return;
  }
  const literal = path.replaceAll(/[.*+?^${}()|[\]\\]/g, String.raw`\$&`);
  const named = new RegExp(String.raw`(?:^|[\s'"=<>;|&(])${literal}(?:$|[\s'"<>;|&)])`);
  let isEarlier = true;
  for (const call of message.content) {
    if (call.type !== "toolCall") {
      continue;
    }
    isEarlier &&= call.id !== api.callId;
    const { command } = call.arguments;
    const written = call.name === "read_file_ref" ? call.arguments.saveTo : call.arguments.path;
    const isAboutIt =
      call.name === "bash"
        ? typeof command === "string" && named.test(command)
        : isEarlier &&
          WRITERS.has(call.name) &&
          typeof written === "string" &&
          isSameFile(written, path);
    const id = isAboutIt ? writers.find((slot) => slot.callId === call.id)?.taskId : undefined;
    if (id !== undefined) {
      await api.waitForTask(id, context);
    }
  }
}

/** After a miss, a command earlier in the round may still be generating a filename that wasn't in its arguments. */
export async function appearedAfterWriters(
  path: string,
  api: ToolExecutionApi,
  context: Context,
): Promise<boolean> {
  if (api.caller !== "model" || !api.env) {
    return false;
  }
  const live = await api.snapshot(LiveDoc, api.conversationId, context);
  const slots = live?.tools ?? [];
  const index = slots.findIndex((slot) => slot.callId === api.callId);
  if (index <= 0) {
    return false;
  }
  const earlier = slots.slice(0, index).filter((slot) => isWriter(slot.name));
  if (!earlier.length) {
    return false;
  }
  await Promise.all(
    earlier.map(async (slot) => {
      if (slot.taskId !== undefined && (slot.status === "running" || slot.status === "pending")) {
        await api.waitForTask(slot.taskId, context);
      }
    }),
  );
  context.abortSignal?.throwIfAborted();
  const found = await api.env.exists(path, context);
  return found.ok && found.value;
}

const MISSING_OR_CHANGING = /^(?:ENOENT:|\[Errno 2\])| changed while it was read$/;

// agent-default (not a user rule): 2026-12-29 — space for the JSON header, dimensions and coordinate advice.
const PREVIEW_OVERHEAD = 4096;
const REGION = obj(
  {
    x: int({ minimum: 0 }),
    y: int({ minimum: 0 }),
    width: int({ minimum: 1 }),
    height: int({ minimum: 1 }),
  },
  {
    description:
      "Read these original pixels at full resolution. x,y are the zero-based top-left corner; width,height are the size.",
  },
);

/** Batches reads beside the files, with serial fallback for daemons without process support. */
export function readImagesSafely<Tool extends ToolRegistration>(
  extension: Extension<Tool>,
  batchRead?: (
    args: unknown,
    api: ToolExecutionApi,
    context: Context,
    preparation?: { region: unknown },
  ) => Promise<ToolExecutionResult | undefined>,
): Extension<Tool> {
  let last: Promise<unknown> = Promise.resolve();
  const tools = extension.tools?.map((tool): Tool => {
    const { parameters } = tool;
    if (tool.name !== "read" || !isJsonObject(parameters)) {
      return tool;
    }
    const properties = isJsonObject(parameters.properties) ? parameters.properties : {};
    const execute: Tool["execute"] = async (args, api, context) => {
      if (isJsonObject(args) && typeof args.path === "string" && PICTURE.test(args.path)) {
        await waitForWriters(args.path, api, context);
      }
      const region = isJsonObject(args) ? args.region : undefined;
      const local = region === undefined ? await batchRead?.(args, api, context) : undefined;
      if (local !== undefined && !tooLarge(local)) {
        return local;
      }
      if (region !== undefined || local !== undefined) {
        const prepared = await batchRead?.(args, api, context, { region });
        if (prepared !== undefined) {
          return prepared.isError && local !== undefined
            ? failedPreparation(
                prepared.diagnostics?.[0]?.message ?? "Invalid image preparation result.",
                local,
              )
            : prepared;
        }
      }
      const result = last.then(async () => {
        const path = isJsonObject(args) && typeof args.path === "string" ? args.path : undefined;
        if (region !== undefined && path !== undefined) {
          return preparedRead(path, region, api, context);
        }
        const read = local ?? (await tool.execute(args, api, context));
        if (read.kind !== undefined || !tooLarge(read) || path === undefined) {
          return read;
        }
        return preparedRead(path, undefined, api, context, read);
      });
      last = result.catch(() => {});
      return result;
    };
    const { maxWidth, maxHeight } = DEFAULT_IMAGE_LIMITS;
    return {
      ...tool,
      parameters: { ...parameters, properties: { ...properties, region: REGION } },
      description: `${tool.description} Large images return a preview (up to ${maxWidth}×${maxHeight} pixels by default). Use region in original pixels for full-resolution details.`,
      execute: async (args, api, context) => {
        if (!isJsonObject(args) || typeof args.path !== "string") {
          return execute(args, api, context);
        }
        let result;
        try {
          result = await execute(args, api, context);
        } catch (error) {
          if (
            !MISSING_OR_CHANGING.test(formatError(error)) ||
            !(await appearedAfterWriters(args.path, api, context))
          ) {
            throw error;
          }
          return execute(args, api, context);
        }
        if (
          result.isError &&
          result.diagnostics?.some((note) => MISSING_OR_CHANGING.test(note.message ?? "")) &&
          (await appearedAfterWriters(args.path, api, context))
        ) {
          return execute(args, api, context);
        }
        return result;
      },
    };
  });
  return tools === undefined ? extension : { ...extension, tools };
}

function tooLarge(result: ToolExecutionResult) {
  return result.diagnostics?.some(
    ({ code, message }) =>
      code === "unsupported_image" && /larger than|too large/.test(message ?? ""),
  );
}

async function preparedRead(
  path: string,
  region: unknown,
  api: ToolExecutionApi,
  context: Context,
  original?: ToolExecutionResult,
): Promise<ToolExecutionResult> {
  const { env } = api;
  if (env === undefined) {
    throw new Error("No execution environment is configured");
  }
  const ref = (await api.agent(context)).model;
  const model = ref && api.models.getModel(ref.provider, ref.modelId);
  const limits = imageLimits(model);
  const absolute = getOrThrow(await env.absolutePath(path, context));
  const args = ["-I", "-c", prepare, absolute, JSON.stringify({ ...limits, region })];
  let output = "";
  const run = async (command: Array<string>) => {
    output = "";
    let overflow = false;
    const status = getOrThrow(
      await env.exec(
        [...command, ...args],
        {
          onOutput(text, _context, { stream }) {
            if (stream === "stdout" && !overflow) {
              overflow = output.length + text.length > limits.maxBytes + PREVIEW_OVERHEAD;
              if (!overflow) {
                output += text;
              }
            }
          },
        },
        context,
      ),
    );
    if (overflow) {
      throw new Error("Image helper exceeded the model's size limit.");
    }
    return status.exitCode;
  };
  try {
    let code = await run(["python3"]);
    if (code === 78) {
      code = await run(["uv", "run", "--offline", "--no-project", "--with", "pillow", "python"]);
    }
    if (code !== 0) {
      throw new Error("Image preparation needs Python 3 with Pillow, installed or in uv's cache.");
    }
    const { error, data, message } = parseJsonObject(output);
    if (typeof error === "string") {
      throw new Error(error);
    }
    const mimeType = typeof data === "string" ? mimeTypeOf(data) : undefined;
    if (
      typeof data !== "string" ||
      data.length > limits.maxBytes ||
      !mimeType ||
      typeof message !== "string"
    ) {
      throw new Error("Invalid image preparation result.");
    }
    const block = { type: "image", data, mimeType } as const;
    return {
      output: [block],
      structuredOutput: block,
      diagnostics: [{ severity: "info", code: "image", message }],
      ...(model &&
        !model.input.includes("image") && { details: { imageUnsupportedByModel: model.id } }),
    };
  } catch (error) {
    context.abortSignal?.throwIfAborted();
    return failedPreparation(formatError(error), original);
  }
}

function failedPreparation(reason: string, original?: ToolExecutionResult): ToolExecutionResult {
  if (original !== undefined) {
    const advice = {
      severity: "info",
      code: "crop_image",
      message: `Preview unavailable: ${reason} Crop it into overlapping parts that fit and read each one.`,
    } as const;
    return { ...original, diagnostics: [...(original.diagnostics ?? []), advice] };
  }
  return {
    output: [],
    isError: true,
    diagnostics: [{ severity: "error", code: "image_region", message: reason }],
  };
}

/** The bytes of an image block, read a piece at a time: a page may ask for dozens at once, which do not fit in memory. */
export function imageBytes(image: ImageContent, store: ImageStore): ReadableStream<Uint8Array> {
  const ref = parseRef(image.data);
  const pieces = (ref === undefined ? [image.data] : store.read(ref.id))[Symbol.iterator]();
  return new ReadableStream({
    type: "bytes",
    pull(controller) {
      const next = pieces.next();
      if (next.done === true) {
        controller.close();
        controller.byobRequest?.respond(0);
      } else {
        controller.enqueue(new Uint8Array(Buffer.from(next.value, "base64")));
      }
    },
  });
}

/** An image's base64 data. */
export function imageData(image: ImageContent, store: ImageStore): string {
  const ref = parseRef(image.data);
  return ref === undefined ? image.data : [...store.read(ref.id)].join("");
}

/** `message` with its stored images, each read once it is looked at. */
function withData<M extends Message>(message: M, store: ImageStore): M {
  const whole = <T extends Content>(block: T): T => {
    const ref = block.type === "image" ? parseRef(block.data) : undefined;
    return ref === undefined
      ? block
      : Object.defineProperty({ ...block }, "data", {
          get: () => [...store.read(ref.id)].join(""),
        });
  };
  return holdsBlocks(message) ? { ...message, content: message.content.map(whole) } : message;
}

/** `entry` with the data of its stored images, each read from `store` only when asked for: together they may not fit. */
export function withImageData<E extends Pick<EntryRecord, "model">>(
  entry: E,
  store: ImageStore,
): E {
  const model = entry.model?.map((message) => withData(message, store));
  return model === undefined ? entry : { ...entry, model };
}

/** The images in an entry, a person's or a tool's, in the order its timeline counts them. */
export function imagesOf(entry: Pick<EntryRecord, "kind" | "model" | "data">): Array<ImageContent> {
  return (entry.model ?? []).flatMap((message) => picturesOf(entry, message));
}
