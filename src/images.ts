import { createHash } from "node:crypto";
import type { Context } from "@earendil-works/chord/context";
import { createAssistantMessageEventStream, getCurrentTools } from "@earendil-works/pi-ai";
import type {
  Api,
  AssistantMessageEventStream,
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

/** The base64 characters of images that fit in the 100 MiB Cloudflare lets a Durable Object send, beside about 15 MB of text. */
const MOST_SENT = 90_000_000;

export function requestLimits(model: Pick<Model<Api>, "provider" | "contextWindow">): ImageLimits {
  if (model.provider === "anthropic") {
    // Anthropic takes 128 MB, with 600 images, or 100 for models with a 200k context window.
    return { count: model.contextWindow > 200_000 ? 600 : 100, size: MOST_SENT };
  }
  if (model.provider === "openai" || model.provider === "openai-codex") {
    // OpenAI takes 512 MB, with 1,500 images: https://developers.openai.com/api/docs/guides/images-vision
    // agent-default (not a user rule): 2026-12-30 — 600 of them, as `KEPT_IMAGES` holds no more. Each time a limit is
    // passed, OpenAI reads most of the conversation again at full price: at 100 images and 16 MB that was a third of
    // what agents who read pictures cost. A ChatGPT plan took 150 images and 80 MB that day, at 10 seconds more a call.
    return { count: 600, size: MOST_SENT };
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
/** The bytes of a whole piece. */
const PIECE_BYTES = (CHUNK / 4) * 3;

/** The most images any model's request may carry; those before them are never sent again unless asked for. */
export const KEPT_IMAGES: ImageLimits = requestLimits({
  provider: "anthropic",
  contextWindow: Infinity,
});
// agent-default (not a user rule): 2026-12-30 — base64 characters of images put in one R2 object, about 25 pictures:
// images a request no longer carries wait in SQLite until there are this many, as R2 bills each write ($4.50 a
// million) and a range of an object reads as fast as an object of its own.
const COLD_BATCH = 16_000_000;
// agent-default (not a user rule): 2026-12-30 — images a batch takes at most, however small.
const COLD_BATCH_COUNT = 256;
// agent-default (not a user rule): 2026-12-30 — images brought back from R2 at once for a request.
const WARMED_AT_ONCE = 8;

/**
 * Keeps image data, as base64, outside the transcript. Saving under an id that exists keeps the data as it was, and
 * counts it as newly in the transcript unless `again`, for an image that was there before.
 */
export type ImageStore = {
  save(id: string, data: string, again?: boolean): void;
  /** The image in pieces, each read when asked for; none when it is not stored. */
  read(id: string): AsyncIterable<string>;
  /** Raw decoded bytes of the image, avoiding base64 round-trips when stored as BLOB/binary. */
  readBytes?(id: string): AsyncIterable<Uint8Array>;
  /** Has the images a request is about to send where they are read fastest. */
  warm(ids: Iterable<string>): Promise<void>;
  /** Notes the images a request of the agent carries, of all it has. */
  carried(ids: Iterable<string>): void;
};

/** A stored piece of an image, in the order pieces are kept. */
export type ChunkKey = { imageId: string; seq: number };

/** Where images that no request will send again are kept: R2, in objects of several images. */
export type ColdImages = {
  put(key: string, length: number, body: AsyncIterable<Uint8Array>): Promise<void>;
  /** `length` bytes of object `key` from `start`; `undefined` when it is gone. */
  get(key: string, start: number, length: number): Promise<ReadableStream<Uint8Array> | undefined>;
  /** A new object's key. */
  key(): string;
};

/** `bucket` as cold storage for one agent's images, under `prefix`. */
export function r2ColdImages(bucket: R2Bucket, prefix: string): ColdImages {
  return {
    key: () => `${prefix}${crypto.randomUUID()}`,
    async put(key, length, body) {
      const { readable, writable } = new FixedLengthStream(length);
      const written = (async () => {
        const writer = writable.getWriter();
        try {
          for await (const chunk of body) {
            await writer.write(chunk);
          }
          await writer.close();
        } catch (error: unknown) {
          await writer.abort(error).catch(() => {});
          throw error;
        }
      })();
      await Promise.all([bucket.put(key, readable), written]);
    },
    async get(key, start, length) {
      const object = await bucket.get(key, { range: { offset: start, length } });
      return object?.body;
    },
  };
}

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

function bytesOf(value: SqlStorageValue | Uint8Array): Uint8Array | undefined {
  if (ArrayBuffer.isView(value)) {
    return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
  }
  if (typeof value === "object" && value !== null) {
    return new Uint8Array(value);
  }
  return undefined;
}

function unpacked(value: SqlStorageValue | Uint8Array): string {
  if (typeof value === "string") {
    return value;
  }
  const bytes = bytesOf(value);
  if (bytes === undefined) {
    throw new Error("A stored image piece is neither text nor bytes");
  }
  return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString("base64");
}

/**
 * Where an image is: `hot` while its pieces are in `image_chunks`, and at `start` of R2 object `object` once it was
 * moved there, as its bytes or, with `text`, as its base64. Its row's `used` orders images by when the transcript or a
 * request last got them.
 */
type Place = {
  size: number;
  hot: boolean;
  cold?: { object: string; start: number; length: number; text: boolean };
};

/** What the last request carried: images among those saved up to `through` that it left out are not sent again. */
type Carried = { through: number; ids: ReadonlySet<string> };

/**
 * Pieces of base64 from the `length` bytes of `body`, which start at a piece of an image kept as bytes or as `text`.
 * Fails on fewer or more bytes.
 */
async function* piecesOf(
  body: ReadableStream<Uint8Array>,
  length: number,
  text: boolean,
): AsyncIterable<string> {
  const unit = text ? CHUNK : PIECE_BYTES;
  const encode = (bytes: Uint8Array) =>
    Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString(
      text ? "latin1" : "base64",
    );
  let held: Array<Uint8Array> = [];
  let heldSize = 0;
  let read = 0;
  for await (const chunk of body) {
    read += chunk.byteLength;
    if (read > length) {
      throw new Error(`R2 gave more than the ${length} bytes asked for`);
    }
    held.push(chunk);
    heldSize += chunk.byteLength;
    if (heldSize < unit) {
      continue;
    }
    const all = Buffer.concat(held);
    let at = 0;
    for (; all.length - at >= unit; at += unit) {
      yield encode(all.subarray(at, at + unit));
    }
    held = at < all.length ? [all.subarray(at)] : [];
    heldSize = all.length - at;
  }
  if (read < length) {
    throw new Error(`R2 gave ${read} of ${length} bytes`);
  }
  if (heldSize > 0) {
    yield encode(Buffer.concat(held));
  }
}

/**
 * Keeps each piece as its bytes, a quarter smaller than its base64; pieces from before are base64 text. Images that no
 * request will send again, those older than the most recent `KEPT_IMAGES`, go to `cold`, from which they are read as
 * before, a little later.
 */
export class SqlImageStore implements ImageStore {
  readonly #storage: ChunkStorage;
  readonly #cold: ColdImages | undefined;
  readonly #background: (work: Promise<unknown>) => void;
  readonly #recent: (() => AsyncIterable<EntryRecord>) | undefined;
  #queue: Promise<unknown> = Promise.resolve();
  readonly #warming = new Map<string, Promise<void>>();
  #isCooling = false;
  #isAskedAgain = false;
  #isRegistered = false;
  #carried: Carried | undefined;

  /**
   * `recent` gives the transcript's entries, newest first, by which to order the images kept from before; `background`
   * keeps the object up while images move.
   */
  constructor(
    storage: ChunkStorage,
    cold?: ColdImages,
    background: (work: Promise<unknown>) => void = () => {},
    recent?: () => AsyncIterable<EntryRecord>,
  ) {
    this.#storage = storage;
    this.#cold = cold;
    this.#background = background;
    this.#recent = recent;
    storage.sql.exec(
      `CREATE TABLE IF NOT EXISTS image_chunks (
         image_id TEXT NOT NULL, seq INTEGER NOT NULL, data TEXT NOT NULL, PRIMARY KEY (image_id, seq)
       ) WITHOUT ROWID`,
    );
    storage.sql.exec(
      `CREATE TABLE IF NOT EXISTS stored_images (
         image_id TEXT PRIMARY KEY, size INTEGER NOT NULL, used INTEGER NOT NULL, hot INTEGER NOT NULL,
         object TEXT, start INTEGER, length INTEGER, text INTEGER
       ) WITHOUT ROWID`,
    );
    storage.sql.exec("CREATE INDEX IF NOT EXISTS stored_images_used ON stored_images (used)");
    storage.sql.exec("CREATE INDEX IF NOT EXISTS stored_images_hot ON stored_images (hot, used)");
  }

  save(id: string, data: string, again = false): void {
    if (again && this.#place(id) !== undefined) {
      return;
    }
    this.#storage.transactionSync(() => {
      for (let seq = 0; seq * CHUNK < data.length; seq++) {
        this.#storage.sql.exec(
          "INSERT OR IGNORE INTO image_chunks (image_id, seq, data) VALUES (?, ?, ?)",
          id,
          seq,
          packed(data.slice(seq * CHUNK, (seq + 1) * CHUNK)),
        );
      }
      this.#storage.sql.exec(
        `INSERT INTO stored_images (image_id, size, used, hot) VALUES (?, ?, ?, 1)
         ON CONFLICT (image_id) DO UPDATE SET used = excluded.used, hot = 1`,
        id,
        data.length,
        this.#nextUse(),
      );
    });
    this.#coolSoon();
  }

  async *read(id: string): AsyncIterable<string> {
    const place = this.#place(id);
    const pieces = Math.ceil((place?.size ?? Infinity) / CHUNK);
    for (let seq = 0; seq < pieces; seq++) {
      const [chunk] = this.#storage.sql
        .exec("SELECT data FROM image_chunks WHERE image_id = ? AND seq = ?", id, seq)
        .toArray();
      if (chunk?.["data"] === undefined) {
        // It may have gone to R2 since the last piece.
        const cold = this.#place(id)?.cold;
        if (cold !== undefined) {
          yield* this.#readCold(id, cold, seq);
        } else if (place !== undefined) {
          throw new Error(`Stored image ${id} lacks piece ${seq}`);
        }
        return;
      }
      yield unpacked(chunk["data"]);
    }
  }

  async *readBytes(id: string): AsyncIterable<Uint8Array> {
    const place = this.#place(id);
    const pieces = Math.ceil((place?.size ?? Infinity) / CHUNK);
    for (let seq = 0; seq < pieces; seq++) {
      const [chunk] = this.#storage.sql
        .exec("SELECT data FROM image_chunks WHERE image_id = ? AND seq = ?", id, seq)
        .toArray();
      const raw = chunk?.["data"];
      if (raw === undefined) {
        const cold = this.#place(id)?.cold;
        if (cold !== undefined) {
          if (!cold.text) {
            const skipped = seq * PIECE_BYTES;
            if (skipped < cold.length) {
              if (this.#cold === undefined) {
                throw new Error(`Image ${id} is in R2, which this store can't reach`);
              }
              const body = await this.#cold.get(
                cold.object,
                cold.start + skipped,
                cold.length - skipped,
              );
              if (body === undefined) {
                throw new Error(`R2 lacks object ${cold.object}, which holds image ${id}`);
              }
              const reader = body.getReader();
              try {
                for (;;) {
                  const { done, value } = await reader.read();
                  if (done) {
                    break;
                  }
                  if (value.byteLength > 0) {
                    yield value;
                  }
                }
              } finally {
                reader.releaseLock();
              }
            }
          } else {
            for await (const piece of this.#readCold(id, cold, seq)) {
              yield new Uint8Array(Buffer.from(piece, "base64"));
            }
          }
        } else if (place !== undefined) {
          throw new Error(`Stored image ${id} lacks piece ${seq}`);
        }
        return;
      }
      if (typeof raw === "string") {
        yield new Uint8Array(Buffer.from(raw, "base64"));
      } else if (ArrayBuffer.isView(raw)) {
        yield new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength);
      } else if (typeof raw === "object" && raw !== null && "byteLength" in raw) {
        yield new Uint8Array(raw);
      } else {
        yield new Uint8Array(Buffer.from(String(raw), "base64"));
      }
    }
  }

  async warm(ids: Iterable<string>): Promise<void> {
    const asked = [...ids];
    const waiting = [...new Set(asked)].filter((id) => {
      const place = this.#place(id);
      return place !== undefined && !place.hot && place.cold !== undefined;
    });
    const next = async (): Promise<void> => {
      const id = waiting.shift();
      if (id === undefined) {
        return;
      }
      const place = this.#place(id);
      if (place?.cold !== undefined && !place.hot) {
        let warming = this.#warming.get(id);
        if (!warming) {
          warming = this.#warmOne(id, place.cold, place.size).finally(() =>
            this.#warming.delete(id),
          );
          this.#warming.set(id, warming);
        }
        await warming;
      }
      return next();
    };
    await Promise.all(Array.from({ length: Math.min(WARMED_AT_ONCE, waiting.length) }, next));
    for (const id of new Set(asked)) {
      const place = this.#place(id);
      const isHere =
        place === undefined
          ? this.#storage.sql
              .exec("SELECT 1 AS found FROM image_chunks WHERE image_id = ? AND seq = 0", id)
              .toArray().length > 0
          : place.hot;
      if (!isHere) {
        throw new Error(`No stored image ${id}`);
      }
    }
  }

  async #warmOne(id: string, cold: NonNullable<Place["cold"]>, expected: number): Promise<void> {
    const clear = () => this.#storage.sql.exec("DELETE FROM image_chunks WHERE image_id = ?", id);
    clear();
    let seq = 0;
    let size = 0;
    try {
      if (!cold.text) {
        let totalBytes = 0;
        for await (const chunk of this.#readColdChunks(id, cold)) {
          this.#storage.sql.exec(
            "INSERT OR REPLACE INTO image_chunks (image_id, seq, data) VALUES (?, ?, ?)",
            id,
            seq++,
            chunk,
          );
          totalBytes += chunk.byteLength;
        }
        if (totalBytes !== cold.length) {
          throw new Error(`R2 gave ${totalBytes} of ${cold.length} bytes`);
        }
        size = Math.ceil(totalBytes / 3) * 4;
        if (size !== expected) {
          throw new Error(`Image ${id} came back from R2 with ${size} of ${expected} characters`);
        }
      } else {
        for await (const piece of this.#readCold(id, cold, 0)) {
          this.#storage.sql.exec(
            "INSERT OR REPLACE INTO image_chunks (image_id, seq, data) VALUES (?, ?, ?)",
            id,
            seq++,
            packed(piece),
          );
          size += piece.length;
        }
        if (size !== expected) {
          throw new Error(`Image ${id} came back from R2 with ${size} of ${expected} characters`);
        }
      }
    } catch (error: unknown) {
      if (this.#place(id)?.hot !== true) {
        clear();
      }
      throw error;
    }
    this.#storage.sql.exec(
      "UPDATE stored_images SET hot = 1, used = ? WHERE image_id = ?",
      this.#nextUse(),
      id,
    );
  }

  #place(id: string): Place | undefined {
    const [row] = this.#storage.sql
      .exec(
        "SELECT size, hot, object, start, length, text FROM stored_images WHERE image_id = ?",
        id,
      )
      .toArray();
    if (row === undefined || typeof row["size"] !== "number") {
      return undefined;
    }
    const { object, start, length } = row;
    return {
      size: row["size"],
      hot: row["hot"] === 1,
      ...(typeof object === "string" &&
        typeof start === "number" &&
        typeof length === "number" && {
          cold: { object, start, length, text: row["text"] === 1 },
        }),
    };
  }

  async *#readColdChunks(id: string, cold: NonNullable<Place["cold"]>): AsyncIterable<Uint8Array> {
    if (this.#cold === undefined) {
      throw new Error(`Image ${id} is in R2, which this store can't reach`);
    }
    const body = await this.#cold.get(cold.object, cold.start, cold.length);
    if (body === undefined) {
      throw new Error(`R2 lacks object ${cold.object}, which holds image ${id}`);
    }
    let carried: Uint8Array = new Uint8Array(0);
    const reader = body.getReader();
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) {
          break;
        }
        if (value.byteLength === 0) {
          continue;
        }
        let combined: Uint8Array;
        if (carried.byteLength === 0) {
          combined = value;
        } else {
          combined = new Uint8Array(carried.byteLength + value.byteLength);
          combined.set(carried, 0);
          combined.set(value, carried.byteLength);
        }
        let offset = 0;
        while (combined.byteLength - offset >= PIECE_BYTES) {
          yield combined.slice(offset, offset + PIECE_BYTES);
          offset += PIECE_BYTES;
        }
        carried = combined.slice(offset);
      }
      if (carried.byteLength > 0) {
        yield carried;
      }
    } finally {
      reader.releaseLock();
    }
  }

  async *#readCold(
    id: string,
    cold: NonNullable<Place["cold"]>,
    from: number,
  ): AsyncIterable<string> {
    const skipped = from * (cold.text ? CHUNK : PIECE_BYTES);
    if (skipped >= cold.length) {
      return;
    }
    if (this.#cold === undefined) {
      throw new Error(`Image ${id} is in R2, which this store can't reach`);
    }
    const length = cold.length - skipped;
    const body = await this.#cold.get(cold.object, cold.start + skipped, length);
    if (body === undefined) {
      throw new Error(`R2 lacks object ${cold.object}, which holds image ${id}`);
    }
    yield* piecesOf(body, length, cold.text);
  }

  #nextUse(): number {
    const [row] = this.#storage.sql
      .exec("SELECT MAX(COALESCE(MAX(used), 0), 0) + 1 AS next FROM stored_images")
      .toArray();
    return typeof row?.["next"] === "number" ? row["next"] : 1;
  }

  /**
   * Notes the images a request carries. Those kept here from before it that it leaves out go to R2 once there are a
   * batch of them: the next request carries the same, and the ones that came since.
   */
  carried(ids: Iterable<string>, moveSoon = true): void {
    this.#carried = { through: this.#nextUse() - 1, ids: new Set(ids) };
    if (moveSoon) {
      this.#coolSoon();
    }
  }

  /** Whether any image is kept here rather than in R2. */
  holdsAny(): boolean {
    return (
      this.#storage.sql.exec("SELECT 1 AS found FROM stored_images WHERE hot = 1 LIMIT 1").toArray()
        .length > 0
    );
  }

  /** Moves the images no request will send again to R2 in the background. */
  #coolSoon(): void {
    if (this.#cold === undefined) {
      return;
    }
    this.#isAskedAgain = this.#isCooling;
    if (this.#isCooling) {
      return;
    }
    this.#isCooling = true;
    this.#background(
      (async () => {
        try {
          if (!this.#isRegistered && this.#recent !== undefined) {
            await this.register(this.#recent(), KEPT_IMAGES);
          }
          let more = true;
          while (more) {
            this.#isAskedAgain = false;
            more = (await this.cool(KEPT_IMAGES, false)) || this.#isAskedAgain;
          }
        } catch (error: unknown) {
          // oxlint-disable-next-line no-console -- Cloudflare Workers Observability ingests structured JSON from console.log.
          console.log(JSON.stringify({ event: "image_cooling_failed", error: formatError(error) }));
        } finally {
          this.#isCooling = false;
        }
      })(),
    );
  }

  /**
   * Moves a batch of the images no request will send again to R2: those the last request left out of what came before
   * it, and any older than the most recent `keep`; with `flush`, even fewer than a batch. Answers whether there are more.
   */
  cool(keep: ImageLimits, flush: boolean): Promise<boolean> {
    const done = this.#queue.then(() => this.#coolOnce(keep, flush));
    this.#queue = done.catch(() => {});
    return done;
  }

  async #coolOnce(keep: ImageLimits, flush: boolean): Promise<boolean> {
    if (this.#cold === undefined) {
      return false;
    }
    const boundary = this.#boundary(keep);
    const carried = this.#carried;
    const isLeft = (id: string, used: number) =>
      (boundary !== undefined && used <= boundary) ||
      (carried !== undefined && used <= carried.through && !carried.ids.has(id));
    const left: Array<{ id: string; size: number; used: number }> = [];
    for (const { image_id: id, size, object, used } of this.#storage.sql
      .exec("SELECT image_id, size, object, used FROM stored_images WHERE hot = 1 ORDER BY used")
      .toArray()) {
      if (
        typeof id !== "string" ||
        typeof size !== "number" ||
        typeof used !== "number" ||
        !isLeft(id, used)
      ) {
        continue;
      }
      if (object === null) {
        left.push({ id, size, used });
      } else {
        this.#dropPieces(id, used, carried);
      }
    }
    const batch: typeof left = [];
    let total = 0;
    for (const image of left) {
      if (batch.length === COLD_BATCH_COUNT || (total >= COLD_BATCH && batch.length > 0)) {
        break;
      }
      batch.push(image);
      total += image.size;
    }
    if (batch.length === 0 || (!flush && total < COLD_BATCH && batch.length < COLD_BATCH_COUNT)) {
      return false;
    }
    await this.#putCold(batch, carried);
    return left.length > batch.length;
  }

  /** The `used` of the newest image beyond `keep`, counted from the most recent; `undefined` when all fit. */
  #boundary(keep: ImageLimits): number | undefined {
    const rows = this.#storage.sql
      .exec("SELECT used, size FROM stored_images ORDER BY used DESC LIMIT ?", keep.count + 1)
      .toArray();
    let total = 0;
    for (const [index, { used, size }] of rows.entries()) {
      total += typeof size === "number" ? size : 0;
      if ((index >= keep.count || total > keep.size) && typeof used === "number") {
        return used;
      }
    }
    return undefined;
  }

  /**
   * Deletes the pieces of image `id`, which R2 has, unless it was saved or brought back since it was `used`, or a
   * request since the one `carried` names carries it.
   */
  #dropPieces(id: string, used: number, carried: Carried | undefined): void {
    this.#storage.transactionSync(() => this.#dropPiecesNow(id, used, carried));
  }

  #dropPiecesNow(id: string, used: number, carried: Carried | undefined): void {
    if (
      this.#warming.has(id) ||
      (this.#carried !== carried && this.#carried?.ids.has(id) === true)
    ) {
      return;
    }
    const [row] = this.#storage.sql
      .exec(
        "UPDATE stored_images SET hot = 0 WHERE image_id = ? AND used <= ? RETURNING image_id",
        id,
        used,
      )
      .toArray();
    if (row !== undefined) {
      this.#storage.sql.exec("DELETE FROM image_chunks WHERE image_id = ?", id);
    }
  }

  async #putCold(
    batch: ReadonlyArray<{ id: string; size: number; used: number }>,
    carried: Carried | undefined,
  ) {
    const cold = this.#cold;
    if (cold === undefined) {
      return;
    }
    const layout = batch.map(({ id, size }) => {
      const pieces = this.#storage.sql
        .exec(
          "SELECT typeof(data) AS type, length(data) AS n FROM image_chunks WHERE image_id = ? ORDER BY seq",
          id,
        )
        .toArray();
      const isBytes = pieces.every(
        ({ type, n }, index) =>
          type === "blob" && (index === pieces.length - 1 || n === PIECE_BYTES),
      );
      const length = isBytes
        ? pieces.reduce((sum, { n }) => sum + (typeof n === "number" ? n : 0), 0)
        : size;
      return { id, pieces: pieces.length, text: !isBytes, length };
    });
    const key = cold.key();
    const storage = this.#storage;
    async function* body(): AsyncIterable<Uint8Array> {
      for (const { id, pieces, text } of layout) {
        for (let seq = 0; seq < pieces; seq++) {
          const [chunk] = storage.sql
            .exec("SELECT data FROM image_chunks WHERE image_id = ? AND seq = ?", id, seq)
            .toArray();
          const data = chunk?.["data"];
          if (data === undefined) {
            throw new Error(`Image ${id} lost piece ${seq} while it was moved`);
          }
          const bytes = text ? undefined : bytesOf(data);
          yield bytes ?? new Uint8Array(Buffer.from(unpacked(data), "latin1"));
        }
      }
    }
    const length = layout.reduce((sum, image) => sum + image.length, 0);
    await cold.put(key, length, body());
    this.#storage.transactionSync(() => {
      let start = 0;
      for (const [index, image] of layout.entries()) {
        this.#storage.sql.exec(
          "UPDATE stored_images SET object = ?, start = ?, length = ?, text = ? WHERE image_id = ?",
          key,
          start,
          image.length,
          image.text ? 1 : 0,
          image.id,
        );
        start += image.length;
        this.#dropPiecesNow(image.id, batch[index]?.used ?? Number.MIN_SAFE_INTEGER, carried);
      }
    });
  }

  /**
   * Notes the images kept from before their places were, ordered by the transcript's `recent` entries, newest first,
   * so that those a request may send stay here. Answers whether there were any.
   */
  async register(recent: AsyncIterable<EntryRecord>, keep: ImageLimits): Promise<boolean> {
    if (this.#isRegistered) {
      return false;
    }
    const unplaced = new Set(
      this.#storage.sql
        .exec(
          `SELECT image_id FROM image_chunks c WHERE seq = 0
             AND NOT EXISTS (SELECT 1 FROM stored_images s WHERE s.image_id = c.image_id)`,
        )
        .toArray()
        .flatMap(({ image_id: id }) => (typeof id === "string" ? [id] : [])),
    );
    if (unplaced.size === 0) {
      this.#isRegistered = true;
      return false;
    }
    const order = new Map<string, number>();
    let total = 0;
    for await (const entry of recent) {
      for (const ref of refsIn(entry).toReversed()) {
        if (!order.has(ref.id)) {
          order.set(ref.id, -(order.size + 1));
          total += ref.size;
          unplaced.delete(ref.id);
        }
      }
      if (order.size > keep.count || total > keep.size || unplaced.size === 0) {
        break;
      }
    }
    const unknown = Number.MIN_SAFE_INTEGER;
    this.#storage.transactionSync(() => {
      this.#storage.sql.exec(
        `INSERT OR IGNORE INTO stored_images (image_id, size, used, hot)
         SELECT image_id, sum(CASE WHEN typeof(data) = 'text' THEN length(data)
           ELSE (length(data) + 2) / 3 * 4 END), ?, 1 FROM image_chunks GROUP BY image_id`,
        unknown,
      );
      for (const [id, used] of order) {
        this.#storage.sql.exec(
          "UPDATE stored_images SET used = ? WHERE image_id = ? AND used = ?",
          used,
          id,
          unknown,
        );
      }
    });
    this.#isRegistered = true;
    return true;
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

export function storedBlock(image: ImageContent, store: ImageStore, again = false): ImageContent {
  const hash = createHash("sha256");
  for (let i = 0; i < image.data.length; i += CHUNK) {
    hash.update(image.data.slice(i, i + CHUNK));
  }
  const id = hash.digest("hex").slice(0, 16);
  store.save(id, image.data, again);
  return { ...image, data: `stored:${id}:${image.data.length}` };
}

/** `content` with each image moved to `store`; `content` itself when it holds none. */
function storeImages<T extends Content>(
  content: ReadonlyArray<T>,
  store: ImageStore,
  again = false,
): ReadonlyArray<T | ImageContent> {
  const result: Array<T | ImageContent> = [];
  let changed = false;
  for (const block of content) {
    if (block.type !== "image" || parseRef(block.data) !== undefined) {
      result.push(block);
      continue;
    }
    result.push(storedBlock(block, store, again));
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
    const content = storeImages(message.content, store, true);
    changed ||= content !== message.content;
    model.push(content === message.content ? message : { ...message, content: [...content] });
  }
  return changed ? { ...entry, model } : entry;
}

/**
 * `storage`, reading transcript entries a few at a time and moving any image they still hold to `store`. Agents from
 * before images were stored apart have them in their entries, more than fits in memory at once.
 */
export function withStoredImages(
  storage: Storage,
  store: ImageStore,
  options?: { fastScan?: () => boolean },
): Storage {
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
      if (options?.fastScan?.() === true) {
        const page = await storage.scanEntries(query, limit, cursor, context);
        const items: Array<EntryRecord> = [];
        for (const item of page.items) {
          items.push(await storeEntryImages(item, store));
        }
        return page.next === undefined ? { items } : { items, next: page.next };
      }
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

type MediaSize = number | { audio: number };

/** Which attachments of a request to leave out: the oldest `leftOut`, of which the model saw those in `seen` before. */
export type ImageWindow = { leftOut: number; seen: ReadonlySet<number> };

/**
 * Fits a transcript's pictures (numbers) and audio into requests. `steps` holds sizes before each answer of the model, and
 * last those it has not answered yet. What an earlier request left out follows from the attachments before it alone, so the
 * start of a request, and the provider's prompt cache, only changes when a limit is passed again: then keep half, or at least the newest if it fits.
 */
export function fitImages(
  steps: ReadonlyArray<ReadonlyArray<MediaSize>>,
  limits: ImageLimits,
): ImageWindow {
  const sizes: Array<MediaSize> = [];
  let pictures = 0;
  let audioSize = 0;
  // agent-default (not a user rule): 2026-12-26 — leave room for images and text under the 100 MiB DO request limit.
  const maxAudioSize = 70_000_000;
  const seen = new Set<number>();
  let leftOut = 0;
  let attached = 0;
  for (const [step, added] of steps.entries()) {
    for (const item of added) {
      sizes.push(item);
      if (typeof item === "number") {
        pictures++;
        attached += item;
      } else {
        audioSize += item.audio;
        attached += item.audio;
      }
      const overflow = attached > limits.size || pictures > limits.count;
      while (
        audioSize > maxAudioSize ||
        attached > limits.size ||
        pictures > limits.count ||
        (overflow &&
          sizes.length - leftOut > 1 &&
          (attached > limits.size / 2 || pictures > limits.count / 2))
      ) {
        const first = sizes[leftOut++];
        if (typeof first === "number") {
          pictures--;
          attached -= first;
        } else if (first !== undefined) {
          audioSize -= first.audio;
          attached -= first.audio;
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
  const steps: Array<Array<MediaSize>> = [[]];
  for (const message of messages) {
    if (message.role === "assistant") {
      steps.push([]);
    } else if (holdsBlocks(message)) {
      for (const block of message.content) {
        if (block.type === "image") {
          const size = parseRef(block.data)?.size ?? block.data.length;
          if (block.mimeType.startsWith("audio/")) {
            if (audio) {
              steps.at(-1)?.push({ audio: size });
            }
          } else {
            steps.at(-1)?.push(size);
          }
        }
      }
    }
  }
  const { leftOut, seen } = fitImages(steps, limits);
  let next = 0;
  const attach = (block: Content): Content => {
    if (block.type !== "image") {
      return block;
    }
    if (block.mimeType.startsWith("audio/")) {
      if (!audio) {
        return { type: "text", text: "[Audio omitted: this model does not accept audio.]" };
      }
      if (next++ >= leftOut) {
        return block;
      }
      return {
        type: "text",
        text: `${UNHEARD} Use read_audio to hear it again.]`,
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

const SEEN = "[You saw image ";
const UNSEEN = "[You have not seen image ";
const UNHEARD = "[Audio omitted to fit the request.";

/** How many pictures and recordings `messages` leave out to fit in a request. */
export function leftOutIn(messages: ReadonlyArray<Message>): number {
  let count = 0;
  for (const message of messages) {
    for (const block of holdsBlocks(message) ? message.content : []) {
      if (
        block.type === "text" &&
        [SEEN, UNSEEN, UNHEARD].some((note) => block.text.startsWith(note))
      ) {
        count += 1;
      }
    }
  }
  return count;
}

function leftOutNote(id: string, seen: boolean): string {
  return seen
    ? `${SEEN}${id} here. It was taken out afterwards to make room for newer images; what you wrote about it at the time was based on the image itself. To look at it again, unchanged, call view_image with id "${id}".]`
    : `${UNSEEN}${id}: too many images arrived in this step to show them all. Call view_image with id "${id}" to look at it, a few images per step.]`;
}

/** An image reference where a request body holds image data: Anthropic's form, Google's, Pi's own, or a data URL. */
const BODY_REF =
  /(?<="type":"base64","media_type":"[a-z0-9/]{1,20}","data":"|"type":"image",(?:"mimeType":"[a-z0-9/]{1,20}",)?"data":"|"inlineData":\{(?:"mimeType":"[a-z0-9/]{1,20}",)?"data":"|"data:[a-z0-9/]{1,20};base64,)stored:([0-9a-f]{16}):(\d+)(?=")/g;

type ExpandedBody = { length: number; chunks: AsyncIterable<Uint8Array>; ids: Array<string> };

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
  async function* chunks(): AsyncIterable<Uint8Array> {
    for (const part of parts) {
      if (!("id" in part)) {
        yield part;
        continue;
      }
      let sent = 0;
      for await (const piece of store.read(part.id)) {
        sent += piece.length;
        yield encoder.encode(piece);
      }
      if (sent !== part.size) {
        throw new Error(`Stored image ${part.id} has ${sent} of ${part.size} characters`);
      }
    }
  }
  const ids = parts.flatMap((part) => ("id" in part ? [part.id] : []));
  return { length, chunks: chunks(), ids };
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
    const { length, chunks, ids } = expandBody(init.body, store);
    await store.warm(ids);
    const { readable, writable } = new FixedLengthStream(length);
    const written = (async () => {
      const writer = writable.getWriter();
      try {
        for await (const chunk of chunks) {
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

/** The stored images a request of `model` with `messages` carries. */
export function carriedBy(model: Model<Api>, messages: ReadonlyArray<Message>): Array<string> {
  const fitted = leaveOutImages(
    messages,
    requestLimits(model),
    takesAudio(model.provider, model.id),
  );
  return refsIn({ model: fitted }).map(({ id }) => id);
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
        // A summary, as of a compaction, is asked for with no tools: the agent's next request carries what it did.
        if (getCurrentTools(context.messages).length > 0) {
          store.carried([]);
        }
        return provider.streamSimple(model, context, options);
      }
      const fitted = fitContext(model, context);
      store.carried(refsIn({ model: fitted.messages }).map(({ id }) => id));
      if (provider.id === INLINE_ONLY) {
        return afterwards(model, async () => {
          const messages = await Promise.all(
            fitted.messages.map((message) => withData(message, store)),
          );
          return provider.streamSimple(model, { ...fitted, messages }, options);
        });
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

/**
 * `provider`, for a model that keeps its own context, as the Antigravity CLI does: a request sends only the images that
 * came after the model's last answer, so those are all it carries.
 */
export function providerWithOwnContext<TApi extends Api>(
  provider: Provider<TApi>,
  store: ImageStore,
): Provider<TApi> {
  const note = (context: TranscriptContext) => {
    const last = context.messages.findLastIndex((message) => message.role === "assistant");
    store.carried(refsIn({ model: context.messages.slice(last + 1) }).map(({ id }) => id));
  };
  return {
    ...provider,
    stream: (model, context, options) => {
      note(context);
      return provider.stream(model, context, options);
    },
    streamSimple: (model, context, options) => {
      note(context);
      return provider.streamSimple(model, context, options);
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
            for await (const piece of store.read(id)) {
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
      const path = isJsonObject(args) && typeof args.path === "string" ? args.path : undefined;
      if (region === undefined && (path === undefined || !PICTURE.test(path))) {
        const read = local ?? (await tool.execute(args, api, context));
        if (read.kind !== undefined || !tooLarge(read) || path === undefined) {
          return read;
        }
        const result = last.then(() => preparedRead(path, undefined, api, context, read));
        last = result.catch(() => {});
        return result;
      }
      const result = last.then(async () => {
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
  const optionsJson = JSON.stringify({ ...limits, region });
  const args = ["-I", "-c", prepare, absolute, optionsJson];
  let output = "";
  const run = async (command: Array<string>, commandArgs: Array<string> = args) => {
    output = "";
    let overflow = false;
    const status = getOrThrow(
      await env.exec(
        [...command, ...commandArgs],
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
    let code = await run(
      ["sh", "-c"],
      [
        'if [ -x /usr/local/bin/read-image ]; then exec /usr/local/bin/read-image "$2" "$3"; else exec python3 -I -c "$1" "$2" "$3"; fi',
        "sh",
        prepare,
        absolute,
        optionsJson,
      ],
    );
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
  if (ref !== undefined && store.readBytes !== undefined) {
    const chunks = store.readBytes(ref.id)[Symbol.asyncIterator]();
    return new ReadableStream({
      type: "bytes",
      async pull(controller) {
        const next = await chunks.next();
        if (next.done === true) {
          controller.close();
          controller.byobRequest?.respond(0);
        } else {
          controller.enqueue(next.value);
        }
      },
    });
  }
  const pieces = (ref === undefined ? toAsync([image.data]) : store.read(ref.id))[
    Symbol.asyncIterator
  ]();
  return new ReadableStream({
    type: "bytes",
    async pull(controller) {
      const next = await pieces.next();
      if (next.done === true) {
        controller.close();
        controller.byobRequest?.respond(0);
      } else {
        controller.enqueue(new Uint8Array(Buffer.from(next.value, "base64")));
      }
    },
  });
}

async function* toAsync<T>(items: Iterable<T>): AsyncIterable<T> {
  yield* items;
}

/** An image's base64 data. */
export async function imageData(image: ImageContent, store: ImageStore): Promise<string> {
  const ref = parseRef(image.data);
  if (ref === undefined) {
    return image.data;
  }
  const pieces: Array<string> = [];
  for await (const piece of store.read(ref.id)) {
    pieces.push(piece);
  }
  return pieces.join("");
}

/** `message` with the data of its stored images. */
async function withData<M extends Message>(message: M, store: ImageStore): Promise<M> {
  if (!holdsBlocks(message)) {
    return message;
  }
  const blocks: ReadonlyArray<Content> = message.content;
  const content = await Promise.all(
    blocks.map(async (block) =>
      block.type === "image" && parseRef(block.data) !== undefined
        ? { ...block, data: await imageData(block, store) }
        : block,
    ),
  );
  return { ...message, content };
}

/** `entry` with the data of its stored images. */
export async function withImageData<E extends Pick<EntryRecord, "model">>(
  entry: E,
  store: ImageStore,
): Promise<E> {
  if (entry.model === undefined) {
    return entry;
  }
  const model = await Promise.all(entry.model.map((message) => withData(message, store)));
  return { ...entry, model };
}

/** The stored images an entry refers to, in order. */
function refsIn(entry: Pick<EntryRecord, "model">): Array<StoredRef> {
  return (entry.model ?? []).flatMap((message) =>
    holdsBlocks(message)
      ? message.content.flatMap((block) => {
          const ref = block.type === "image" ? parseRef(block.data) : undefined;
          return ref === undefined ? [] : [ref];
        })
      : [],
  );
}

/** The stream `start` gives once it has it, or a failed answer for `model`. */
function afterwards(
  model: Model<Api>,
  start: () => Promise<AssistantMessageEventStream>,
): AssistantMessageEventStream {
  const events = createAssistantMessageEventStream();
  void (async () => {
    try {
      const inner = await start();
      for await (const event of inner) {
        events.push(event);
      }
      events.end(await inner.result());
    } catch (error: unknown) {
      events.push({
        type: "error",
        reason: "error",
        error: {
          role: "assistant",
          content: [],
          api: model.api,
          provider: model.provider,
          model: model.id,
          usage: {
            input: 0,
            output: 0,
            cacheRead: 0,
            cacheWrite: 0,
            totalTokens: 0,
            cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
          },
          stopReason: "error",
          errorMessage: formatError(error),
          timestamp: Date.now(),
        },
      });
    }
  })();
  return events;
}

/** The images in an entry, a person's or a tool's, in the order its timeline counts them. */
export function imagesOf(entry: Pick<EntryRecord, "kind" | "model" | "data">): Array<ImageContent> {
  return (entry.model ?? []).flatMap((message) => picturesOf(entry, message));
}
