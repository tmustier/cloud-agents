/** Gives Cloudflare's names to what this host has, so that the server runs unchanged. */
import { registerHooks } from "node:module";
import { setTimeout as rest } from "node:timers/promises";
import { timingSafeEqual } from "node:crypto";
import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import { extname, join, normalize } from "node:path";
import { Readable } from "node:stream";
import type { BlobMeta, BlobStore } from "./ports.ts";
import { settled, waiting } from "./gate.ts";
import { LocalSocket } from "./sockets.ts";

type Any = any;
const given: Any = { exports: {}, env: {} };
(globalThis as Any).__host = given;

/** Whatever is exported later is found, as Cloudflare's `exports` is a live view. */
given.view = new Proxy({}, { get: (_, name) => given.exports[name], has: (_, name) => name in given.exports });

const WORKERS = `
const host = globalThis.__host;
class Base { constructor(ctx, env) { this.ctx = ctx; this.env = env; } }
export class DurableObject extends Base {}
export class WorkerEntrypoint extends Base {}
export class WorkflowEntrypoint extends Base {}
export class RpcTarget {}
export class RpcStub {}
export const exports = host.view;
export const env = host.env;
export const waitUntil = (work) => void Promise.resolve(work).catch((error) => console.error(error));
export const tracing = undefined;
export default {};
`;
const SOCKETS = `export const connect = () => { throw new Error("No raw sockets on this host yet"); };`;
const MODULES: Record<string, string> = { "cloudflare:workers": WORKERS, "cloudflare:sockets": SOCKETS };

registerHooks({
  resolve: (name, context, next) =>
    name.startsWith("cloudflare:") ? { url: name, shortCircuit: true } : next(name, context),
  load: (url, context, next) =>
    url.startsWith("cloudflare:")
      ? { format: "module", source: MODULES[url] ?? "export default {};", shortCircuit: true }
      : next(url, context),
});

export const provide = (exports: object, env: object) => {
  given.exports = exports;
  Object.assign(given.env, env);
};

const PlainResponse = globalThis.Response;
const PlainRequest = globalThis.Request;

globalThis.Response = new Proxy(PlainResponse, {
  construct: (Kind, [body, init = {}], target) => {
    const isSwitch = init.status === 101;
    const made = Reflect.construct(Kind, [body, isSwitch ? { ...init, status: 200 } : init], target);
    if (isSwitch) {
      Object.defineProperty(made, "status", { value: 101 });
    }
    made.webSocket = init.webSocket ?? (init instanceof PlainResponse ? (init as Any).webSocket : null) ?? null;
    return made;
  },
}) as Any;
if (!("webSocket" in PlainResponse.prototype)) {
  Object.defineProperty(PlainResponse.prototype, "webSocket", { value: null, writable: true, configurable: true });
}
/** Node wants to be told that a body is a stream, and reads the parts of a request only from a plain object. */
const plainInit = (init: Any) =>
  init instanceof PlainRequest
    ? { method: init.method, headers: init.headers, body: init.body, signal: init.signal, redirect: init.redirect, duplex: "half" }
    : init?.body instanceof ReadableStream
      ? { ...init, duplex: "half" }
      : init;
globalThis.Request = new Proxy(PlainRequest, {
  construct: (Kind, [input, init], target) => Reflect.construct(Kind, [input, plainInit(init)], target),
}) as Any;
const plainFetch = globalThis.fetch;
globalThis.fetch = async (input: Any, init?: Any) => {
  await settled();
  return await plainFetch(input, plainInit(init));
};

class FixedLengthStream extends TransformStream {
  constructor(length: number | bigint) {
    let left = Number(length);
    super({
      transform(chunk, controller) {
        left -= chunk.byteLength;
        if (left < 0) {
          throw new TypeError("Attempt to write too many bytes through a FixedLengthStream.");
        }
        controller.enqueue(chunk);
      },
      flush() {
        if (left > 0) {
          throw new TypeError("FixedLengthStream did not see all expected bytes before close().");
        }
      },
    });
  }
}

/** Only what puts text before the end of an element, as the page needs. */
class HTMLRewriter {
  readonly #ends: Array<{ tag: string; handler: Any }> = [];
  on(tag: string, handler: Any) {
    this.#ends.push({ tag, handler });
    return this;
  }
  transform(page: Response) {
    const ends = this.#ends;
    const body = (async function* () {
      let html = await page.text();
      for (const { tag, handler } of ends) {
        const at = html.lastIndexOf(`</${tag}>`);
        const waiting: Array<(end: Any) => Promise<void>> = [];
        handler.element({ onEndTag: (then: Any) => waiting.push(then) });
        yield new TextEncoder().encode(html.slice(0, at));
        for (const then of waiting) {
          const before: Array<string> = [];
          await then({ before: (text: string) => before.push(text) });
          yield new TextEncoder().encode(before.join(""));
        }
        html = html.slice(at);
      }
      yield new TextEncoder().encode(html);
    })();
    const headers = new Headers(page.headers);
    headers.delete("content-length");
    return new Response(page.body === null ? null : (ReadableStream.from(body) as Any), { status: page.status, headers });
  }
}

const cached = new Map<string, { status: number; headers: Array<[string, string]>; body: ArrayBuffer }>();
Object.assign(globalThis, {
  FixedLengthStream,
  IdentityTransformStream: TransformStream,
  HTMLRewriter,
  WebSocketPair: class {
    constructor() {
      [(this as Any)[0], (this as Any)[1]] = LocalSocket.pair();
    }
  },
  scheduler: { wait: (ms: number, of?: Any) => waiting(rest(ms, undefined, of)) },
});
Object.defineProperty(globalThis, "caches", {
  configurable: true,
  value: {
    default: {
      match: async (key: Request | string) => {
        const found = cached.get(typeof key === "string" ? key : key.url);
        return found && new Response(found.body.slice(0), found);
      },
      put: async (key: Request | string, answer: Response) => {
        const body = await answer.arrayBuffer();
        cached.set(typeof key === "string" ? key : key.url, { status: answer.status, headers: [...answer.headers], body });
      },
      delete: async (key: Request | string) => cached.delete(typeof key === "string" ? key : key.url),
    },
  },
});
(crypto.subtle as Any).timingSafeEqual ??= (one: Any, two: Any) => {
  const [a, b] = [one, two].map((of) => (ArrayBuffer.isView(of) ? new Uint8Array(of.buffer, of.byteOffset, of.byteLength) : new Uint8Array(of)));
  if (a!.byteLength !== b!.byteLength) {
    throw new TypeError("Input buffers must have the same byte length.");
  }
  return timingSafeEqual(a!, b!);
};

const HTTP: Record<string, string> = {
  "content-type": "contentType",
  "content-language": "contentLanguage",
  "content-disposition": "contentDisposition",
  "content-encoding": "contentEncoding",
  "cache-control": "cacheControl",
};
const httpOf = (of: Any): Record<string, string> =>
  of instanceof Headers
    ? Object.fromEntries(Object.entries(HTTP).flatMap(([header, name]) => (of.has(header) ? [[name, of.get(header)!]] : [])))
    : { ...of };

/** A store of blobs, as an R2 binding. */
export function bucket(store: BlobStore) {
  const described = (key: string, meta: BlobMeta) => ({
    key,
    version: meta.etag,
    size: meta.size,
    etag: meta.etag,
    httpEtag: `"${meta.etag}"`,
    uploaded: new Date(meta.uploaded),
    httpMetadata: meta.http,
    customMetadata: meta.custom,
    checksums: {},
    storageClass: "Standard",
    writeHttpMetadata: (headers: Headers) => {
      for (const [header, name] of Object.entries(HTTP)) {
        if (meta.http[name] !== undefined) {
          headers.set(header, meta.http[name]!);
        }
      }
    },
  });
  const holds = (only: Any, meta: BlobMeta | undefined) => {
    if (only === undefined) {
      return true;
    }
    const plain = (of: string) => of.replace(/^(?:W\/)?"(.*)"$/, "$1");
    const match = only instanceof Headers ? only.get("if-match") : only.etagMatches;
    const not = only instanceof Headers ? only.get("if-none-match") : only.etagDoesNotMatch;
    return (
      (match == null || (meta !== undefined && (match === "*" || plain(match) === meta.etag))) &&
      (not == null || meta === undefined || (not !== "*" && plain(not) !== meta.etag))
    );
  };
  const rangeOf = (range: Any, size: number) => {
    if (range === undefined) {
      return undefined;
    }
    if (range instanceof Headers) {
      const [, from, to] = /^bytes=(\d*)-(\d*)$/.exec(range.get("range") ?? "") ?? [];
      if (!from && !to) {
        return undefined;
      }
      const offset = from ? Number(from) : Math.max(0, size - Number(to));
      return { offset, length: (from && to ? Math.min(size, Number(to) + 1) : size) - offset };
    }
    const offset = range.suffix === undefined ? (range.offset ?? 0) : Math.max(0, size - range.suffix);
    return { offset, length: Math.min(range.length ?? size, size - offset) };
  };
  const bytesOf = (body: Any): ReadableStream<Uint8Array> | Uint8Array =>
    body === null
      ? new Uint8Array()
      : typeof body === "string"
        ? new TextEncoder().encode(body)
        : body instanceof ReadableStream
          ? body
          : body instanceof Blob
            ? (body.stream() as Any)
            : ArrayBuffer.isView(body)
              ? new Uint8Array(body.buffer, body.byteOffset, body.byteLength)
              : new Uint8Array(body);
  // Two writes that each ask for what is there first would otherwise both find nothing.
  let writing: Promise<unknown> = Promise.resolve();
  const inTurn = <T>(work: () => Promise<T>): Promise<T> => {
    const done = writing.then(work);
    writing = done.catch(() => {});
    return done;
  };
  const upload = (key: string, uploadId: string) => {
    const part = (number: number) => `\u0001parts/${uploadId}/${String(number).padStart(5, "0")}`;
    return {
      key,
      uploadId,
      uploadPart: async (partNumber: number, body: Any) => ({
        partNumber,
        etag: (await store.write(part(partNumber), bytesOf(body), { http: {}, custom: {} })).etag,
      }),
      complete: async (parts: Array<{ partNumber: number }>) => {
        const of = await store.head(`\u0001uploads/${uploadId}`);
        if (of === undefined) {
          throw new Error("completeMultipartUpload: The specified multipart upload does not exist. (10024)");
        }
        const whole = ReadableStream.from(
          (async function* () {
            for (const { partNumber } of parts.toSorted((a, b) => a.partNumber - b.partNumber)) {
              yield* store.read(part(partNumber)) as Any;
            }
          })(),
        );
        const meta = await store.write(key, whole as Any, of);
        await store.delete([...(await store.keys(`\u0001parts/${uploadId}/`)), `\u0001uploads/${uploadId}`]);
        return described(key, meta);
      },
      abort: async () => store.delete([...(await store.keys(`\u0001parts/${uploadId}/`)), `\u0001uploads/${uploadId}`]),
    };
  };
  return {
    head: async (key: string) => {
      const meta = await store.head(key);
      return meta === undefined ? null : described(key, meta);
    },
    get: async (key: string, of: Any = {}) => {
      const meta = await store.head(key);
      if (meta === undefined) {
        return null;
      }
      const about = described(key, meta);
      if (!holds(of.onlyIf, meta)) {
        return about;
      }
      const range = rangeOf(of.range, meta.size);
      const answer = new PlainResponse(store.read(key, range) as Any);
      return Object.assign(about, {
        range: range ?? { offset: 0, length: meta.size },
        body: answer.body,
        get bodyUsed() {
          return answer.bodyUsed;
        },
        text: () => answer.text(),
        json: () => answer.json(),
        bytes: () => (answer as Any).bytes(),
        blob: () => answer.blob(),
        arrayBuffer: () => answer.arrayBuffer(),
      });
    },
    put: async (key: string, body: Any, of: Any = {}) => {
      const write = async () =>
        described(key, await store.write(key, bytesOf(body), { http: httpOf(of.httpMetadata), custom: { ...of.customMetadata } }));
      return of.onlyIf === undefined
        ? await write()
        : await inTurn(async () => (holds(of.onlyIf, await store.head(key)) ? await write() : null));
    },
    delete: async (keys: string | Array<string>) => store.delete([keys].flat()),
    list: async ({ prefix = "", limit = 1000, cursor, startAfter, delimiter }: Any = {}) => {
      const after = cursor ?? startAfter;
      const all = (await store.keys(prefix)).filter((key) => !key.startsWith("\u0001") && (after === undefined || key > after));
      const folders = new Set<string>();
      const plain = all.filter((key) => {
        const at = delimiter === undefined ? -1 : key.indexOf(delimiter, prefix.length);
        if (at >= 0) {
          folders.add(key.slice(0, at + delimiter.length));
        }
        return at < 0;
      });
      const shown = plain.slice(0, limit);
      const objects = [];
      for (const key of shown) {
        const meta = await store.head(key);
        if (meta !== undefined) {
          objects.push(described(key, meta));
        }
      }
      const truncated = plain.length > shown.length;
      return { objects, truncated, ...(truncated && { cursor: shown.at(-1) }), delimitedPrefixes: [...folders] };
    },
    createMultipartUpload: async (key: string, of: Any = {}) => {
      const uploadId = crypto.randomUUID();
      await store.write(`\u0001uploads/${uploadId}`, new Uint8Array(), {
        http: httpOf(of.httpMetadata),
        custom: { ...of.customMetadata },
      });
      return upload(key, uploadId);
    },
    resumeMultipartUpload: upload,
  };
}

const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".mjs": "text/javascript", ".css": "text/css; charset=utf-8",
  ".json": "application/json", ".svg": "image/svg+xml", ".png": "image/png", ".jpg": "image/jpeg", ".ico": "image/x-icon",
  ".woff2": "font/woff2", ".wasm": "application/wasm", ".webmanifest": "application/manifest+json", ".ttf": "font/ttf", ".txt": "text/plain; charset=utf-8",
};

/** The built page's files. What isn't one is the page itself, as it has its own addresses. */
export const assets = (folder: string) => ({
  fetch: async (input: Request | string | URL, init?: RequestInit) => {
    const request = new Request(input, init);
    const wanted = normalize(decodeURIComponent(new URL(request.url).pathname));
    const isFile = async (path: string) => (await stat(path).catch(() => undefined))?.isFile() === true;
    const path = wanted !== "/" && (await isFile(join(folder, wanted))) ? wanted : "/index.html";
    const { size, mtimeMs } = await stat(join(folder, path));
    const etag = `"${size.toString(36)}-${Math.floor(mtimeMs).toString(36)}"`;
    const headers = {
      etag,
      "content-type": TYPES[extname(path)] ?? "application/octet-stream",
      "cache-control": "public, max-age=0, must-revalidate",
    };
    return request.headers.get("if-none-match") === etag
      ? new Response(null, { status: 304, headers })
      : new Response(
          request.method === "HEAD" ? null : (Readable.toWeb(createReadStream(join(folder, path))) as Any),
          { headers: { ...headers, "content-length": String(size) } },
        );
  },
});
