import { types } from "node:util";
import { isFromBrowser } from "./egress-policy";
import { parseJsonObject } from "./parse";

const DATA = 256 * 1024;
const BATCH = 1024 * 1024;
const HEADER = 9;
// Workers limits a WebSocket message to 32 MiB.
const WS_MESSAGE = 32 * 1024 * 1024;
const FRAME_LIMITS = new Map<string, number>([
  ["Y", 0],
  ["Q", BATCH - HEADER],
  ["D", DATA],
  ["E", 0],
  ["X", 0],
  ["T", WS_MESSAGE],
  ["B", WS_MESSAGE],
  ["C", 125],
] as const);
type Reply = "H" | "D" | "X" | "E" | "T" | "B" | "t" | "b" | "C" | "A" | "R";

type Budget = (bytes: number) => Promise<void> | undefined;
/** A request that failed on our side of the tunnel, not one the guest gave up on. */
export type BrokenRequest = { host: string; bytes: number; ms: number; error: unknown };

type Input = Pick<ReadableStreamDefaultReader<Uint8Array>, "read">;

// agent-default (not a user rule): 2027-01-01 — how much more arrives before the guest hears that it may forget it.
const ACKNOWLEDGE = 4 * 1024 * 1024;
const MARK = 16;

/**
 * Has the guest send again what its provider lost, which `marksLoss` shows as an empty chunk: names how many bytes
 * arrived before the gap and a random mark, and goes on after that mark, as the guest then continues from there.
 */
export function refilled(
  input: Input,
  tell: (type: "A" | "R", payload: Buffer) => void,
  lost: (received: number) => void,
): Input {
  let received = 0;
  let told = 0;
  let sought: { mark: Buffer; tail: Buffer } | undefined;
  const count = () => {
    const payload = Buffer.alloc(8);
    payload.writeBigUInt64BE(BigInt(received));
    return payload;
  };
  return {
    async read() {
      while (true) {
        const { done, value } = await input.read();
        if (done) {
          if (sought) {
            throw new Error(`The guest's output was lost after ${received} bytes`);
          }
          return { done, value };
        }
        let bytes = value;
        if (value.length === 0) {
          const mark = Buffer.from(crypto.getRandomValues(new Uint8Array(MARK)));
          sought = { mark, tail: Buffer.alloc(0) };
          lost(received);
          tell("R", Buffer.concat([count(), mark]));
          continue;
        }
        if (sought) {
          const seen: Buffer = Buffer.concat([sought.tail, value]);
          const at = seen.indexOf(sought.mark);
          if (at === -1) {
            sought.tail = seen.subarray(1 - MARK);
            continue;
          }
          sought = undefined;
          bytes = seen.subarray(at + MARK);
          if (bytes.length === 0) {
            continue;
          }
        }
        received += bytes.length;
        if (received - told >= ACKNOWLEDGE) {
          told = received;
          tell("A", count());
        }
        return { done, value: bytes };
      }
    },
  };
}

async function* frames(input: Input, budget?: Budget) {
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
        const max = FRAME_LIMITS.get(type);
        if (max === undefined || size < 0 || size > max || (id === 0) !== (type === "Y")) {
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
  return async (id: number, type: Reply, signal: AbortSignal, payload?: Uint8Array) => {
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
  const upgrade =
    method === "GET" && !body && headers.get("upgrade")?.toLowerCase() === "websocket";
  strip(headers);
  if (upgrade) {
    headers.set("upgrade", "websocket");
    headers.delete("sec-websocket-extensions");
    headers.delete("sec-websocket-key");
    headers.delete("sec-websocket-version");
  }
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
  if (response.webSocket) {
    headers.delete("sec-websocket-accept");
    headers.delete("sec-websocket-extensions");
  }
  const cookies = headers.getSetCookie();
  headers.delete("set-cookie");
  return Buffer.from(
    JSON.stringify({
      status: response.status,
      headers: [...headers, ...cookies.map((value) => ["set-cookie", value])],
    }),
  );
}

/** How many bytes the body must have. A compressed one has been unpacked, so its length says nothing. */
function promisedLength(headers: Headers): number | undefined {
  const length = headers.get("content-length");
  return length === null || headers.has("content-encoding") || !/^\d+$/.test(length)
    ? undefined
    : Number(length);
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

type Exchange = {
  readonly abort: AbortController;
  upload: ExchangeUploadState;
  socket?: WebSocket;
};

function relaySocket(
  socket: WebSocket,
  signal: AbortSignal,
  write: (type: Reply, data: Buffer) => Promise<void>,
) {
  const done = Promise.withResolvers<void>();
  let pending = Promise.resolve();
  let queued = 0;
  const stop = () => {
    done.resolve();
    if (socket.readyState === WebSocket.OPEN) {
      socket.close();
    }
  };
  const send = (type: "T" | "B" | "C", data: Buffer) => {
    queued += data.length + HEADER;
    // agent-default (not a user rule): 2026-12-31 — bound buffering when envd cannot keep up with the upstream socket.
    if (queued > WS_MESSAGE + HEADER) {
      done.reject(new Error("Guest WebSocket backlog exceeded"));
      return;
    }
    pending = pending
      .then(async () => {
        let offset = 0;
        while (!signal.aborted && data.length - offset > DATA) {
          await write(type === "T" ? "t" : "b", data.subarray(offset, offset + DATA));
          offset += DATA;
        }
        await write(type, data.subarray(offset));
        queued -= data.length + HEADER;
      })
      .catch(done.reject);
  };
  socket.binaryType = "arraybuffer";
  socket.addEventListener("message", ({ data }) => {
    if (typeof data === "string") {
      send("T", Buffer.from(data));
    } else if (types.isArrayBuffer(data)) {
      send("B", Buffer.from(data));
    } else {
      done.reject(new Error("Unsupported WebSocket message"));
    }
  });
  socket.addEventListener("close", ({ code, reason }) => {
    if (code !== 1006) {
      const payload = Buffer.alloc(code && code !== 1005 ? 2 + Buffer.byteLength(reason) : 0);
      if (payload.length) {
        payload.writeUInt16BE(code);
        payload.write(reason, 2);
      }
      send("C", payload);
    }
    void pending.then(done.resolve, done.reject);
  });
  socket.addEventListener("error", () => done.reject(new Error("Guest WebSocket failed")));
  socket.accept();
  if (signal.aborted) {
    stop();
  } else {
    signal.addEventListener("abort", stop, { once: true });
  }
  return done.promise;
}

function forwardMessage(socket: WebSocket, type: string, payload: Buffer) {
  const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
  if (type === "C") {
    if (payload.length) {
      socket.close(payload.readUInt16BE(), decoder.decode(payload.subarray(2)));
    } else {
      socket.close();
    }
  } else {
    socket.send(type === "T" ? decoder.decode(payload) : payload);
  }
}
type TunnelPhase = "handshaking" | "open" | "closed";

export function guestTunnel(
  input: ReadableStream<Uint8Array>,
  output: WritableStream<Uint8Array>,
  /** `ended` resolves once nothing more is read from the response. */
  send: (request: Request, ended: Promise<void>) => Promise<Response>,
  budget?: Budget,
  broken?: (request: BrokenRequest) => void,
  /** For a guest told to keep its output; hears after how many bytes some of it was lost. */
  lost?: (received: number) => void,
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
    const ended = Promise.withResolvers<void>();
    const since = Date.now();
    let host = "";
    let bytes = 0;
    try {
      const { destination, method, headers, body } = requestHead(payload);
      host = destination.host;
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
      const response = await send(new Request(destination, init), ended.promise);
      if (response.webSocket) {
        const socket = response.webSocket;
        exchange.socket = socket;
        const head = reply(id, "H", signal, responseHead(response));
        await relaySocket(socket, signal, async (type, bytes) => {
          await head;
          await reply(id, type, signal, bytes);
        });
        await head;
        await reply(id, "E", signal);
        return;
      }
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
        const promised = promisedLength(response.headers);
        while (true) {
          const { done, value } = await stream.read();
          if (done) {
            if (promised !== undefined && bytes !== promised) {
              throw new Error(`Response ended at ${bytes} of ${promised} bytes`);
            }
            break;
          }
          bytes += value.length;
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
    } catch (error) {
      if (!signal.aborted) {
        broken?.({ host, bytes, ms: Date.now() - since, error });
        await reply(id, "X", signal);
      }
    } finally {
      ended.resolve();
      if (active.get(id) === exchange) {
        stop(id);
      }
    }
  }
  async function run() {
    try {
      const tell = (type: "A" | "R", told: Buffer) => {
        void reply(0, type, disconnected.signal, told).catch(fail);
      };
      const whole = lost ? refilled(reader, tell, lost) : reader;
      for await (const { id, type, payload } of frames(whole, budget)) {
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
          if (type === "B" || type === "T" || type === "C") {
            try {
              if (!exchange.socket) {
                throw new Error("Guest socket not open");
              }
              forwardMessage(exchange.socket, type, payload);
            } catch {
              await reply(id, "X", exchange.abort.signal);
              stop(id);
            }
          } else if (type === "D") {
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
