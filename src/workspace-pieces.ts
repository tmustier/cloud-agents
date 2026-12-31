import { isJsonObject, parseJsonObject } from "./parse";
import type { RangeSource } from "./sandbox-machine";
import { PART_BYTES, wholeParts } from "./workspace-upload";

// agent-default (not a user rule): 2026-12-30 — files this large are kept apart from the archive, so that a backup sends
// only those that changed; smaller ones, some 2% of a large repository's bytes, go in the archive each time.
export const PIECE_BYTES = 64 * 1024;
// agent-default (not a user rule): 2026-12-30 — the most files kept apart, the largest first, as their list is in memory.
export const MOST_PIECES = 20_000;
// agent-default (not a user rule): 2026-12-30 — how much a pack of pieces holds before the next one begins.
const PACK_BYTES = 128 * 1024 * 1024;
const GONE = 2;
const TRAILER = 33;
const RAW = 0;
const DEFLATED = 1;

/** A file as the machine found it: path from the workspace, size, SHA-256, mode, user, group and mtime in ns. */
export type Found = [string, number, string, number, number, number, string];
/**
 * A file kept apart, and where its bytes are: a pack under the agent's folder, an offset in it, how many bytes they
 * take there and whether they are deflated (1) or not (0).
 */
export type Piece = [...Found, string, number, number, number];
/** The pieces of one backup, and the size of each pack they are in. */
export type PieceList = { packs: Record<string, number>; files: Array<Piece> };

function filePath(path: unknown): boolean {
  return (
    typeof path === "string" &&
    path.startsWith("./") &&
    !/[\0\n\\]/.test(path) &&
    path
      .slice(2)
      .split("/")
      .every((part) => part !== "" && part !== "." && part !== "..")
  );
}

const byteCount = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0;

function hasFile(value: Array<unknown>): boolean {
  return (
    filePath(value[0]) &&
    byteCount(value[1]) &&
    typeof value[2] === "string" &&
    /^[0-9a-f]{64}$/.test(value[2]) &&
    [value[3], value[4], value[5]].every(Number.isSafeInteger) &&
    typeof value[6] === "string" &&
    /^-?\d+$/.test(value[6])
  );
}

function isFound(value: unknown): value is Found {
  return Array.isArray(value) && value.length === 7 && hasFile(value);
}

/** A piece as backups of 30 December 2026 listed it, before files were deflated. */
type RawPiece = [...Found, string, number];

function isPiece(value: unknown): value is Piece | RawPiece {
  return (
    Array.isArray(value) &&
    (value.length === 9 ||
      (value.length === 11 &&
        byteCount(value[9]) &&
        ((value[10] === RAW && value[9] === value[1]) ||
          (value[10] === DEFLATED && value[9] > 0)))) &&
    hasFile(value) &&
    typeof value[7] === "string" &&
    Number.isSafeInteger(value[8])
  );
}

function withStored(piece: Piece | RawPiece): Piece {
  return piece.length === 11 ? piece : [...piece, piece[1], RAW];
}

/** Reads what the machine's scan printed. */
export function parseFound(text: string): Array<Found> {
  const files = parseJsonObject(text)["files"];
  if (!Array.isArray(files) || !files.every(isFound)) {
    throw new Error("The machine's list of files is not valid");
  }
  return files;
}

export function parsePieceList(text: string): PieceList {
  const parsed = parseJsonObject(text);
  const packs = parsed["packs"];
  const files = parsed["files"];
  if (
    !isJsonObject(packs) ||
    !Object.values(packs).every(byteCount) ||
    !Array.isArray(files) ||
    !files.every(isPiece)
  ) {
    throw new Error("Not a list of pieces");
  }
  const sizes: Record<string, number> = {};
  for (const [pack, size] of Object.entries(packs)) {
    sizes[pack] = Number(size);
  }
  const pieces = files.map(withStored);
  for (const [, , , , , , , pack, offset, stored] of pieces) {
    const packSize = sizes[pack];
    if (typeof packSize !== "number" || offset < 0 || offset + stored > packSize) {
      throw new Error("A piece lies outside its pack");
    }
  }
  return { packs: sizes, files: pieces };
}

export async function readPieceList(files: R2Bucket, key: string): Promise<PieceList> {
  const object = await files.get(key);
  if (object === null) {
    throw new Error(`${key} is missing from R2`);
  }
  const text = await new Response(object.body.pipeThrough(new DecompressionStream("gzip"))).text();
  return parsePieceList(text);
}

export async function writePieceList(
  files: R2Bucket,
  key: string,
  list: PieceList,
  customMetadata: Record<string, string>,
): Promise<void> {
  const packed = new Blob([JSON.stringify(list)])
    .stream()
    .pipeThrough(new CompressionStream("gzip"));
  await files.put(key, await new Response(packed).arrayBuffer(), {
    httpMetadata: { contentType: "application/gzip" },
    customMetadata,
  });
}

/** The pack keys a list of pieces needs. */
export function packsOf(folder: string, list: PieceList | undefined): Array<string> {
  return list === undefined ? [] : Object.keys(list.packs).map((pack) => packKey(folder, pack));
}

export function packKey(folder: string, pack: string): string {
  return `${folder}/pieces/${pack}`;
}

/**
 * Which files are kept already, in `lists` (the latest backup's first), and which must be sent. A pack of which less
 * than half is still used sends its files again, so that it can go once the backups that use it do.
 */
export type PiecePlan = { kept: Array<Piece>; send: Array<Found>; packs: Record<string, number> };

export function planPieces(
  found: ReadonlyArray<Found>,
  lists: ReadonlyArray<PieceList>,
): PiecePlan {
  const where = new Map<string, [string, number, number, number]>();
  const sizes: Record<string, number> = {};
  for (const list of lists) {
    for (const [, , sha, , , , , pack, offset, stored, encoding] of list.files) {
      if (!where.has(sha)) {
        where.set(sha, [pack, offset, stored, encoding]);
      }
    }
    Object.assign(sizes, list.packs);
  }
  const used = new Map<string, Set<number>>();
  const usedBytes = new Map<string, number>();
  const count = (pack: string, offset: number, size: number) => {
    const offsets = used.get(pack) ?? new Set();
    if (!offsets.has(offset)) {
      offsets.add(offset);
      usedBytes.set(pack, (usedBytes.get(pack) ?? 0) + size);
    }
    used.set(pack, offsets);
  };
  for (const [, , , , , , , pack, offset, stored] of lists[0]?.files ?? []) {
    count(pack, offset, stored);
  }
  for (const file of found) {
    const at = where.get(file[2]);
    if (at !== undefined) {
      count(at[0], at[1], at[2]);
    }
  }
  const isWorthKeeping = (pack: string) =>
    2 * (usedBytes.get(pack) ?? 0) >= (sizes[pack] ?? Number.POSITIVE_INFINITY);
  const kept: Array<Piece> = [];
  const send: Array<Found> = [];
  const packs: Record<string, number> = {};
  for (const file of found) {
    const at = where.get(file[2]);
    const size = at && sizes[at[0]];
    if (at !== undefined && size !== undefined && isWorthKeeping(at[0])) {
      kept.push([...file, ...at]);
      packs[at[0]] = size;
    } else {
      send.push(file);
    }
  }
  return { kept, send, packs };
}

/** Reads exactly as many bytes as asked for, straight into the caller's buffer where the stream lets it. */
class Exactly {
  readonly #reader:
    | { whole: ReadableStreamBYOBReader }
    | { chunks: ReadableStreamDefaultReader<Uint8Array> };
  #left: Uint8Array = new Uint8Array();

  constructor(stream: ReadableStream<Uint8Array>) {
    const whole = wholeParts(stream);
    this.#reader = whole === undefined ? { chunks: stream.getReader() } : { whole };
  }

  /** Reads `view`'s length; the bytes are in the returned view, which may be over a buffer moved from `view`'s. */
  async readInto(view: Uint8Array): Promise<Uint8Array> {
    if (view.byteLength === 0) {
      return view;
    }
    if ("whole" in this.#reader) {
      // A BYOB read can transfer the buffer, leaving view.byteLength at zero.
      const length = view.byteLength;
      const { value } = await this.#reader.whole.readAtLeast(length, view);
      if (value === undefined || value.byteLength !== length) {
        throw new Error("The machine's output ended early");
      }
      return value;
    }
    let filled = 0;
    while (filled < view.byteLength) {
      if (this.#left.byteLength === 0) {
        const { done, value } = await this.#reader.chunks.read();
        if (done) {
          throw new Error("The machine's output ended early");
        }
        this.#left = value;
      }
      const count = Math.min(this.#left.byteLength, view.byteLength - filled);
      view.set(this.#left.subarray(0, count), filled);
      this.#left = this.#left.subarray(count);
      filled += count;
    }
    return view;
  }

  async isAtEnd(): Promise<boolean> {
    if (this.#left.byteLength > 0) {
      return false;
    }
    if ("whole" in this.#reader) {
      const { value } = await this.#reader.whole.read(new Uint8Array(1));
      return value === undefined || value.byteLength === 0;
    }
    const { done, value } = await this.#reader.chunks.read();
    if (done) {
      return true;
    }
    return value.byteLength === 0 && this.isAtEnd();
  }

  async cancel(reason: unknown): Promise<void> {
    await ("whole" in this.#reader ? this.#reader.whole : this.#reader.chunks).cancel(reason);
  }

  release(): void {
    ("whole" in this.#reader ? this.#reader.whole : this.#reader.chunks).releaseLock();
  }
}

/** One pack being written, in uniform parts as R2 requires, or with one put when it is small. */
class Pack {
  readonly key: string;
  size = 0;
  #part: Uint8Array = new Uint8Array(PART_BYTES);
  #used = 0;
  #parts: Array<R2UploadedPart> = [];
  #upload: R2MultipartUpload | undefined;

  constructor(
    readonly name: string,
    folder: string,
    readonly files: R2Bucket,
    readonly metadata: R2MultipartOptions,
    readonly noteUpload: (key: string, uploadId: string) => void,
  ) {
    this.key = packKey(folder, name);
  }

  /** Reads `count` bytes of the machine's output into this pack. */
  async take(from: Exactly, count: number): Promise<void> {
    let left = count;
    while (left > 0) {
      const room = Math.min(left, PART_BYTES - this.#used);
      const got = await from.readInto(this.#part.subarray(this.#used, this.#used + room));
      this.#part = new Uint8Array(got.buffer, 0, PART_BYTES);
      this.#used += room;
      this.size += room;
      left -= room;
      if (this.#used === PART_BYTES) {
        await this.#send();
      }
    }
  }

  async #send(): Promise<void> {
    if (this.#upload === undefined) {
      this.#upload = await this.files.createMultipartUpload(this.key, this.metadata);
      this.noteUpload(this.key, this.#upload.uploadId);
    }
    this.#parts.push(await this.#upload.uploadPart(this.#parts.length + 1, this.#part));
    this.#used = 0;
  }

  async finish(): Promise<void> {
    const last = this.#part.subarray(0, this.#used);
    if (this.#upload === undefined) {
      await this.files.put(this.key, last, this.metadata);
      return;
    }
    if (this.#used > 0) {
      this.#parts.push(await this.#upload.uploadPart(this.#parts.length + 1, last));
    }
    await this.#upload.complete(this.#parts);
  }

  async abort(): Promise<void> {
    await this.#upload?.abort();
  }
}

/**
 * Stores what the machine sends of `wanted`, in their order: each file's length, bytes, SHA-256 and whether it changed
 * while it was read. A file gone meanwhile is left out, as are copies of it whose contents then differ.
 */
export async function storePieces(options: {
  files: R2Bucket;
  folder: string;
  metadata: R2MultipartOptions;
  stream: ReadableStream<Uint8Array>;
  exit: Promise<number>;
  wanted: ReadonlyArray<Found>;
  name: () => string;
  /** Hears of each object before it is written, and of its multipart upload. */
  note: (key: string, uploadId?: string) => void;
}): Promise<{ pieces: Array<Piece>; packs: Record<string, number>; changed: boolean }> {
  const from = new Exactly(options.stream);
  const packs: Record<string, number> = {};
  const pieces: Array<Piece> = [];
  let changed = false;
  let pack: Pack | undefined;
  const close = async () => {
    if (pack !== undefined) {
      await pack.finish();
      packs[pack.name] = pack.size;
      pack = undefined;
    }
  };
  try {
    for (const file of options.wanted) {
      const header = await from.readInto(new Uint8Array(9));
      const view = new DataView(header.buffer, header.byteOffset, 9);
      const length = Number(view.getBigUint64(0));
      const encoding = view.getUint8(8);
      if (!Number.isSafeInteger(length) || (encoding !== RAW && encoding !== DEFLATED)) {
        throw new Error("The machine sent a file it can't have");
      }
      let offset = pack?.size ?? 0;
      for (;;) {
        const sized = await from.readInto(new Uint8Array(4));
        const count = new DataView(sized.buffer, sized.byteOffset, 4).getUint32(0);
        if (count === 0) {
          break;
        }
        if (pack === undefined) {
          pack = new Pack(
            options.name(),
            options.folder,
            options.files,
            options.metadata,
            (key, id) => options.note(key, id),
          );
          options.note(pack.key);
          offset = 0;
        }
        await pack.take(from, count);
      }
      const stored = (pack?.size ?? 0) - offset;
      const trailer = await from.readInto(new Uint8Array(TRAILER));
      const flags = trailer[32] ?? GONE;
      if (flags === GONE) {
        changed = true;
      } else {
        changed ||= flags !== 0;
        const sha = [...trailer.subarray(0, 32)]
          .map((byte) => byte.toString(16).padStart(2, "0"))
          .join("");
        const [path, expectedLength, expectedSha, mode, uid, gid, mtime] = file;
        changed ||= length !== expectedLength || sha !== expectedSha;
        if ((encoding === RAW && length !== stored) || (encoding === DEFLATED && stored === 0)) {
          throw new Error("The machine sent an incomplete piece");
        }
        if (pack !== undefined) {
          pieces.push([
            path,
            length,
            sha,
            mode,
            uid,
            gid,
            mtime,
            pack.name,
            offset,
            stored,
            encoding,
          ]);
        } else {
          // Empty now: the archive has it, as it is left out of the pieces.
          changed = true;
        }
      }
      if (pack !== undefined && pack.size >= PACK_BYTES) {
        await close();
      }
    }
    if (!(await from.isAtEnd())) {
      throw new Error("The machine sent more than was asked for");
    }
    const code = await options.exit;
    if (code !== 0) {
      throw new Error(`Sending the larger files failed with exit ${code}`);
    }
    await close();
    return { pieces, packs, changed };
  } catch (error) {
    await from.cancel(error).catch(() => {});
    await pack?.abort().catch(() => {});
    throw error;
  } finally {
    from.release();
  }
}

/** The pieces in the order they are read back: by pack, then offset. */
export function restoreOrder(list: PieceList): Array<Piece> {
  return list.files.toSorted((a, b) => (a[7] === b[7] ? a[8] - b[8] : a[7] < b[7] ? -1 : 1));
}

export type PiecesStream = {
  stream: ReadableStream<Uint8Array>;
  /** Settles once all is written, or when it failed. */
  sent: Promise<void>;
  stop: () => void;
};

type Run = { pack: string; offset: number; length: number };

/** What the machine reads to write the pieces back: the length of their list, the list, then their bytes in its order. */
function piecesLayout(list: PieceList) {
  const order = restoreOrder(list);
  const header = new TextEncoder().encode(
    JSON.stringify(
      order.map(([path, size, sha, mode, uid, gid, mtime, , , stored, encoding]) => [
        path,
        size,
        sha,
        mode,
        uid,
        gid,
        mtime,
        stored,
        encoding,
      ]),
    ),
  );
  const head = new Uint8Array(8 + header.byteLength);
  new DataView(head.buffer).setBigUint64(0, BigInt(header.byteLength));
  head.set(header, 8);
  const runs: Array<Run> = [];
  for (const [, , , , , , , pack, offset, stored] of order) {
    const last = runs.at(-1);
    if (last !== undefined && last.pack === pack && last.offset + last.length === offset) {
      last.length += stored;
    } else if (stored > 0) {
      runs.push({ pack, offset, length: stored });
    }
  }
  return { head, runs };
}

async function writeRun(
  files: R2Bucket,
  folder: string,
  run: Run,
  write: (chunk: Uint8Array) => Promise<void>,
): Promise<void> {
  const object = await files.get(packKey(folder, run.pack), {
    range: { offset: run.offset, length: run.length },
  });
  if (object === null) {
    throw new Error(`Pack ${run.pack} is missing from R2`);
  }
  let count = 0;
  const body: ReadableStream<unknown> = object.body;
  for await (const chunk of body) {
    if (!ArrayBuffer.isView(chunk)) {
      throw new Error(`Pack ${run.pack} gave something other than bytes`);
    }
    count += chunk.byteLength;
    await write(new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength));
  }
  if (count !== run.length) {
    throw new Error(`Pack ${run.pack} gave ${count} bytes of ${run.length}`);
  }
}

/** The same bytes as `piecesStream`, for a machine that takes several ranges of them at once. */
export function piecesSource(files: R2Bucket, folder: string, list: PieceList): RangeSource {
  const { head, runs } = piecesLayout(list);
  return {
    size: runs.reduce((size, run) => size + run.length, head.length),
    async read(offset, length) {
      const { readable, writable } = new FixedLengthStream(length);
      const writer = writable.getWriter();
      const end = offset + length;
      void (async () => {
        try {
          if (offset < head.length) {
            await writer.write(head.subarray(offset, end));
          }
          let at = head.length;
          for (const run of runs) {
            const from = Math.max(offset, at);
            const to = Math.min(end, at + run.length);
            if (from < to) {
              await writeRun(
                files,
                folder,
                { pack: run.pack, offset: run.offset + from - at, length: to - from },
                (chunk) => writer.write(chunk),
              );
            }
            at += run.length;
          }
          await writer.close();
        } catch (error) {
          await writer.abort(error).catch(() => {});
        }
      })();
      return readable;
    },
  };
}

/** Fetches the pieces from R2 one run of adjacent pieces at a time. */
export function piecesStream(files: R2Bucket, folder: string, list: PieceList): PiecesStream {
  const { head, runs } = piecesLayout(list);
  const { readable, writable } = new TransformStream<Uint8Array, Uint8Array>();
  const writer = writable.getWriter();
  const stopped = new AbortController();
  const sent = (async () => {
    try {
      await writer.write(head);
      for (const run of runs) {
        await writeRun(files, folder, run, async (chunk) => {
          stopped.signal.throwIfAborted();
          await writer.write(chunk);
        });
      }
      await writer.close();
    } catch (error) {
      await writer.abort(error).catch(() => {});
      throw error;
    }
  })();
  const stop = () => {
    stopped.abort(new Error("The machine stopped reading"));
    void writer.abort(stopped.signal.reason).catch(() => {});
  };
  return { stream: readable, sent, stop };
}
