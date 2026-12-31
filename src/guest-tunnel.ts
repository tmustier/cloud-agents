import { isFromBrowser } from "./egress-policy";
import { parseJsonObject } from "./parse";

const DATA = 256 * 1024;
const BATCH = 1024 * 1024;
const HEADER = 9;

type Budget = (bytes: number) => Promise<void> | undefined;

async function* frames(input: ReadableStreamDefaultReader<Uint8Array>, budget?: Budget) {
  const header = Buffer.alloc(HEADER);
  let target = header;
  let filled = 0;
  while (true) {
    const { done, value } = await input.read();
    if (done) {
      if (filled || target !== header) {
        throw new Error("Truncated guest frame");
      }
      return;
    }
    const wait = budget?.(value.length);
    if (wait) {
      await wait;
    }
    for (let offset = 0; offset < value.length;) {
      const n = Math.min(value.length - offset, target.length - filled);
      target.set(value.subarray(offset, offset + n), filled);
      filled += n;
      offset += n;
      if (filled !== target.length) {
        break;
      }
      filled = 0;
      const id = header.readUInt32BE(4);
      const type = header.toString("latin1", 8);
      if (target === header) {
        const size = header.readUInt32BE() - 5;
        const max = type === "Q" ? BATCH - HEADER : type === "D" ? DATA : 0;
        if (
          !["Y", "Q", "D", "E", "X"].includes(type) ||
          size < 0 ||
          size > max ||
          (id === 0) !== (type === "Y")
        ) {
          throw new Error("Invalid guest frame");
        }
        target = Buffer.alloc(size);
        if (size) {
          continue;
        }
      }
      yield { id, type, payload: target };
      target = header;
    }
  }
}

function batches(
  writer: WritableStreamDefaultWriter<Uint8Array>,
  fail: (error: unknown) => void,
  budget?: Budget,
) {
  const pending = Buffer.alloc(BATCH);
  let size = 0;
  let flushing: Promise<void> | undefined;
  async function flush() {
    // Each envd write costs a full HTTP round trip. Collect frames until the next I/O turn.
    await new Promise<void>((resolve) => {
      setTimeout(resolve, 0);
    });
    if (size) {
      const bytes = Buffer.from(pending.subarray(0, size));
      size = 0;
      await writer.write(bytes);
    }
    flushing = size ? flush().catch(fail) : undefined;
  }
  return async (
    id: number,
    type: "H" | "D" | "X" | "E",
    signal: AbortSignal,
    payload?: Uint8Array,
  ) => {
    const length = HEADER + (payload?.length ?? 0);
    if (length > BATCH) {
      throw new Error("Oversized guest response header");
    }
    const wait = budget?.(length);
    if (wait) {
      await wait.catch(fail);
    }
    while (size + length > BATCH) {
      if (signal.aborted) {
        return;
      }
      await flushing;
    }
    if (signal.aborted) {
      return;
    }
    pending.writeUInt32BE(length - 4, size);
    pending.writeUInt32BE(id, size + 4);
    pending[size + 8] = type.charCodeAt(0);
    if (payload) {
      pending.set(payload, size + HEADER);
    }
    size += length;
    flushing ??= flush().catch(fail);
  };
}

function strip(headers: Headers) {
  const connection = headers.get("connection")?.split(",") ?? [];
  for (const key of [
    "connection",
    "proxy-connection",
    "keep-alive",
    "proxy-authenticate",
    "proxy-authorization",
    "te",
    "trailer",
    "transfer-encoding",
    "upgrade",
    "content-length",
    ...connection,
  ]) {
    if (key.trim()) {
      headers.delete(key.trim());
    }
  }
}

function requestHead(payload: Uint8Array) {
  const {
    url,
    method,
    headers: fields,
    body,
  } = parseJsonObject(new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(payload));
  if (
    typeof url !== "string" ||
    typeof method !== "string" ||
    !Array.isArray(fields) ||
    typeof body !== "boolean"
  ) {
    throw new Error("Invalid guest request");
  }
  const destination = new URL(url);
  if (
    !["http:", "https:"].includes(destination.protocol) ||
    destination.username ||
    destination.password ||
    /^(connect|trace|track)$/i.test(method)
  ) {
    throw new Error("Invalid guest destination or method");
  }
  const headers = new Headers();
  for (const field of fields) {
    if (
      !Array.isArray(field) ||
      field.length !== 2 ||
      typeof field[0] !== "string" ||
      typeof field[1] !== "string"
    ) {
      throw new Error("Invalid guest header");
    }
    headers.append(field[0], field[1]);
  }
  const browser = isFromBrowser(headers);
  strip(headers);
  if (browser && !isFromBrowser(headers)) {
    throw new Error("Invalid guest browser headers");
  }
  for (const key of [
    "host",
    "expect",
    "x-browser-connect",
    "x-agent-id",
    "x-runner-id",
    "x-runner-owner",
    "x-host",
    "x-port",
  ]) {
    headers.delete(key);
  }
  return { destination, method, headers, body };
}

function responseHead(response: Response) {
  const headers = new Headers(response.headers);
  strip(headers);
  headers.delete("content-encoding");
  const cookies = headers.getSetCookie();
  headers.delete("set-cookie");
  return Buffer.from(
    JSON.stringify({
      status: response.status,
      headers: [...headers, ...cookies.map((value) => ["set-cookie", value])],
    }),
  );
}

function upload() {
  type UploadPhase = "open" | "ended" | "stopped";
  let controller: ReadableStreamDefaultController<Uint8Array>;
  let resume: (() => void) | undefined;
  let phase: UploadPhase = "open";
  const stream = new ReadableStream<Uint8Array>(
    {
      start(sink) {
        controller = sink;
      },
      pull() {
        resume?.();
      },
      cancel() {
        phase = "stopped";
        resume?.();
      },
    },
    { highWaterMark: DATA, size: (chunk) => Math.max(1, chunk.length) },
  );
  return {
    stream,
    async write(bytes: Uint8Array) {
      if (phase === "open" && (controller.desiredSize ?? 0) <= 0) {
        await new Promise<void>((resolve) => {
          resume = resolve;
        });
      }
      if (phase === "open") {
        controller.enqueue(bytes);
      }
    },
    end() {
      if (phase === "open") {
        phase = "ended";
        controller.close();
      }
    },
    stop() {
      if (phase === "open") {
        phase = "stopped";
        controller.error(new Error("Guest request stopped"));
      } else {
        phase = "stopped";
      }
      resume?.();
    },
  };
}

type ExchangeUploadState =
  | { readonly kind: "none" }
  | { readonly kind: "open"; readonly body: ReturnType<typeof upload> }
  | { readonly kind: "ended" }
  | { readonly kind: "stopped" };

type Exchange = { readonly abort: AbortController; upload: ExchangeUploadState };
type TunnelPhase = "handshaking" | "open" | "closed";

export function guestTunnel(
  input: ReadableStream<Uint8Array>,
  output: WritableStream<Uint8Array>,
  send: (request: Request) => Promise<Response>,
  budget?: Budget,
) {
  const ready = Promise.withResolvers<void>();
  const reader = input.getReader();
  const writer = output.getWriter();
  const active = new Map<number, Exchange>();
  const disconnected = new AbortController();
  let tunnelPhase: TunnelPhase = "handshaking";
  let inputEnded = false;
  function stop(id: number) {
    const exchange = active.get(id);
    active.delete(id);
    if (exchange !== undefined) {
      exchange.abort.abort();
      if (exchange.upload.kind === "open") {
        exchange.upload.body.stop();
      }
      exchange.upload = { kind: "stopped" };
    }
  }
  function fail(error: unknown) {
    if (disconnected.signal.aborted) {
      return;
    }
    tunnelPhase = "closed";
    disconnected.abort(error);
    for (const id of active.keys()) {
      stop(id);
    }
    void reader.cancel(error).catch(fail);
    void writer.abort(error).catch(fail);
  }
  const reply = batches(writer, fail, budget);
  async function serve(id: number, payload: Uint8Array, exchange: Exchange) {
    const { signal } = exchange.abort;
    try {
      const { destination, method, headers, body } = requestHead(payload);
      let bodyStream: ReadableStream<Uint8Array> | undefined;
      if (body) {
        const created = upload();
        exchange.upload = { kind: "open", body: created };
        bodyStream = created.stream;
      }
      const init = {
        method,
        headers,
        body: bodyStream,
        duplex: "half",
        redirect: "manual" as const,
        signal,
      };
      const response = await send(new Request(destination, init));
      const stream: ReadableStreamDefaultReader<Uint8Array> | undefined =
        response.body?.getReader();
      const cancel = () => {
        void stream?.cancel().catch(() => exchange.abort.abort());
      };
      if (signal.aborted) {
        cancel();
        return;
      }
      signal.addEventListener("abort", cancel, { once: true });
      await reply(id, "H", signal, responseHead(response));
      if (stream) {
        while (true) {
          const { done, value } = await stream.read();
          if (done) {
            break;
          }
          for (let offset = 0; offset < value.length; offset += DATA) {
            await reply(id, "D", signal, value.subarray(offset, offset + DATA));
          }
        }
      }
      await reply(id, "E", signal);
      signal.removeEventListener("abort", cancel);
      if (active.get(id) === exchange) {
        active.delete(id);
        if (exchange.upload.kind === "open") {
          exchange.upload.body.stop();
        }
        exchange.upload = { kind: "stopped" };
      }
    } catch {
      if (!signal.aborted) {
        await reply(id, "X", signal);
      }
    } finally {
      if (active.get(id) === exchange) {
        stop(id);
      }
    }
  }
  async function run() {
    try {
      for await (const { id, type, payload } of frames(reader, budget)) {
        if (tunnelPhase === "handshaking") {
          if (type !== "Y") {
            throw new Error("Missing guest handshake");
          }
          tunnelPhase = "open";
          ready.resolve();
          continue;
        }
        const exchange = active.get(id);
        if (type === "Y" || (type === "Q" && exchange)) {
          throw new Error("Duplicate guest frame");
        }
        if (type === "Q") {
          const wait = budget?.(0);
          if (wait) {
            await wait;
          }
          disconnected.signal.throwIfAborted();
          const next: Exchange = { abort: new AbortController(), upload: { kind: "none" } };
          active.set(id, next);
          void serve(id, payload, next).catch(fail);
        } else if (type === "X") {
          stop(id);
        } else if (exchange) {
          if (type === "D") {
            if (exchange.upload.kind !== "open") {
              throw new Error("Unexpected guest body frame");
            }
            if (!inputEnded) {
              await exchange.upload.body.write(payload);
            }
          } else {
            if (exchange.upload.kind === "ended" || exchange.upload.kind === "stopped") {
              throw new Error("Unexpected guest body frame");
            }
            if (exchange.upload.kind === "open") {
              exchange.upload.body.end();
            }
            exchange.upload = { kind: "ended" };
          }
        }
      }
      disconnected.signal.throwIfAborted();
      if (tunnelPhase !== "open") {
        throw new Error("Guest disconnected before handshake");
      }
      tunnelPhase = "closed";
      for (const id of active.keys()) {
        stop(id);
      }
      await writer.close();
    } catch (error) {
      fail(error);
      ready.reject(error);
      throw error;
    }
  }
  void writer.closed.catch(fail);
  void reader.closed.then(() => {
    inputEnded = true;
    for (const exchange of active.values()) {
      if (exchange.upload.kind === "open") {
        exchange.upload.body.stop();
        exchange.upload = { kind: "stopped" };
      }
    }
  }, fail);
  return { ready: ready.promise, closed: run() };
}
