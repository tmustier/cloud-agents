import { outputPipe } from "./process-output";
import { isJsonObject, parseJsonObject } from "./parse";
import type { MachineProcess, ProcessOptions } from "./sandbox-machine";

type RequestEnvd = (path: string, init: RequestInit) => Promise<Response>;

// https://connectrpc.com/docs/protocol/#streaming-rpcs
function envelope(json: string): Uint8Array {
  const data = new TextEncoder().encode(json);
  const frame = new Uint8Array(5 + data.length);
  new DataView(frame.buffer).setUint32(1, data.length);
  frame.set(data, 5);
  return frame;
}

async function* envelopes(body: ReadableStream<unknown>, method: string) {
  const header = Buffer.alloc(5);
  let filled = 0;
  let remaining = 0;
  const parts: Array<Uint8Array> = [];
  for await (const value of body) {
    if (!ArrayBuffer.isView(value)) {
      throw new Error("Invalid E2B response bytes");
    }
    const chunk = new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
    let offset = 0;
    while (offset < chunk.length) {
      if (filled < 5) {
        const n = Math.min(5 - filled, chunk.length - offset);
        header.set(chunk.subarray(offset, offset + n), filled);
        filled += n;
        offset += n;
        if (filled < 5) {
          break;
        }
        remaining = header.readUInt32BE(1);
      }
      const n = Math.min(remaining, chunk.length - offset);
      parts.push(chunk.subarray(offset, offset + n));
      offset += n;
      remaining -= n;
      if (remaining !== 0) {
        break;
      }
      const frame = Buffer.concat(parts);
      parts.length = 0;
      filled = 0;
      if (header[0] === 2) {
        const { error } = parseJsonObject(frame.toString());
        if (isJsonObject(error)) {
          throw new Error(`E2B ${method}: ${error.code}: ${error.message}`);
        }
        return;
      }
      if (header[0] !== 0) {
        throw new Error("Invalid E2B process event");
      }
      yield frame;
    }
  }
  throw new Error("Truncated E2B process stream");
}

async function* events(body: ReadableStream<unknown>) {
  for await (const frame of envelopes(body, "Start")) {
    const { event } = parseJsonObject(frame.toString());
    if (!isJsonObject(event)) {
      throw new Error("Invalid E2B process event");
    }
    yield event;
  }
}

// agent-default (not a user rule): 2026-12-30 — bound each envd message and each upload below the HTTP request limit.
const INPUT_BYTES = 1024 * 1024;
const STREAM_BYTES = 64 * INPUT_BYTES;

// https://github.com/e2b-dev/infra/blob/main/packages/envd/spec/process/process.proto#L117-L134
function varint(value: number) {
  const bytes = [];
  while (value >= 128) {
    bytes.push((value & 127) | 128);
    value >>>= 7;
  }
  bytes.push(value);
  return bytes;
}

function inputFrame(prefix: Array<number>, payload?: Uint8Array) {
  const bytes = payload?.length ?? 0;
  const result = Buffer.alloc(5 + prefix.length + bytes);
  result.writeUInt32BE(prefix.length + bytes, 1);
  result.set(prefix, 5);
  if (payload) {
    result.set(payload, 5 + prefix.length);
  }
  return result;
}

function startFrame(pid: number) {
  const selector = [8, ...varint(pid)];
  const process = [10, selector.length, ...selector];
  return inputFrame([10, process.length, ...process]);
}

function dataFrame(data: Uint8Array) {
  const stdin = [10, ...varint(data.length)];
  const input = [18, ...varint(data.length + stdin.length), ...stdin];
  return inputFrame([18, ...varint(data.length + input.length), ...input], data);
}

function batches() {
  let pending = new Uint8Array(INPUT_BYTES);
  let size = 0;
  return new TransformStream<Uint8Array, Uint8Array>({
    transform(bytes, controller) {
      for (let offset = 0; offset < bytes.byteLength;) {
        const n = Math.min(bytes.byteLength - offset, INPUT_BYTES - size);
        pending.set(bytes.subarray(offset, offset + n), size);
        size += n;
        offset += n;
        if (size === INPUT_BYTES) {
          controller.enqueue(pending);
          pending = new Uint8Array(INPUT_BYTES);
          size = 0;
        }
      }
    },
    flush(controller) {
      if (size) {
        controller.enqueue(pending.subarray(0, size));
      }
    },
  });
}

export async function e2bExec(
  request: RequestEnvd,
  argv: Array<string>,
  options: ProcessOptions & { proxyInput?: boolean } = {},
): Promise<MachineProcess> {
  const [cmd, ...args] = argv;
  if (!cmd) {
    throw new Error("Missing E2B executable");
  }
  const { env, cwd, signal, stdin } = options;
  signal?.throwIfAborted();
  const abort = new AbortController();
  async function rpc(
    method: "Start" | "SendInput" | "SendSignal" | "CloseStdin",
    payload:
      | {
          process: { cmd: string; args: Array<string>; envs?: ProcessOptions["env"]; cwd?: string };
          stdin: boolean;
        }
      | { process: { pid: number }; input?: { stdin: string }; signal?: number },
  ) {
    const start = method === "Start";
    const json = JSON.stringify(payload);
    const response = await request(`/process.Process/${method}`, {
      method: "POST",
      headers: {
        Authorization: `Basic ${btoa("root:")}`,
        "Connect-Protocol-Version": "1",
        "Content-Type": start ? "application/connect+json" : "application/json",
        // E2B's SDK requests pings to keep idle Start streams open across proxies.
        ...(start && { "Keepalive-Ping-Interval": "50" }),
      },
      body: start ? envelope(json) : json,
      signal: method === "SendSignal" ? undefined : abort.signal,
    });
    if (!response.ok && !(method === "SendSignal" && response.status === 404)) {
      throw new Error(`E2B ${method} (${response.status}): ${await response.text()}`);
    }
    if (!start) {
      await response.arrayBuffer();
    }
    return response;
  }
  const response = await rpc("Start", {
    process: { cmd, args, envs: env, cwd },
    stdin: stdin !== undefined,
  });
  if (!response.body) {
    throw new Error("Missing E2B process stream");
  }
  const messages = events(response.body);
  const first = await messages.next();
  const start = first.value?.start;
  if (
    !isJsonObject(start) ||
    typeof start.pid !== "number" ||
    !Number.isSafeInteger(start.pid) ||
    start.pid <= 0
  ) {
    await messages.return();
    throw new Error("Missing E2B process ID");
  }
  const process = { pid: start.pid };
  const out = outputPipe();
  const err = options.stderr === "ignore" ? undefined : outputPipe();
  type ProcessPhase = "running" | "killing" | "finished";
  let phase: ProcessPhase = "running";
  function fail(error: unknown) {
    if (phase === "finished") {
      return;
    }
    out.fail(error);
    err?.fail(error);
    abort.abort(error);
    kill();
  }
  function kill() {
    if (phase !== "running") {
      return;
    }
    phase = "killing";
    void rpc("SendSignal", { process, signal: 9 }).catch(fail);
  }
  async function readOutput() {
    let code: number | undefined;
    try {
      for await (const event of messages) {
        if (isJsonObject(event.data)) {
          if (typeof event.data.stdout === "string") {
            await out.write(event.data.stdout);
          } else if (typeof event.data.stderr === "string") {
            await err?.write(event.data.stderr);
          } else {
            throw new Error("Invalid E2B output");
          }
        } else if (isJsonObject(event.end)) {
          // Protobuf JSON omits zero-valued fields.
          const status = event.end.exitCode ?? 0;
          if (typeof status !== "number" || !Number.isInteger(status)) {
            throw new Error("Invalid E2B exit code");
          }
          code = status;
        } else if (!isJsonObject(event.keepalive)) {
          throw new Error("Unexpected E2B process event");
        }
      }
      abort.signal.throwIfAborted();
      if (code === undefined) {
        throw new Error("Missing E2B process exit");
      }
      out.close();
      err?.close();
      return code;
    } catch (error) {
      fail(error);
      throw abort.signal.reason ?? error;
    } finally {
      phase = "finished";
      signal?.removeEventListener("abort", kill);
      if (stdin !== "pipe" || options.proxyInput) {
        abort.abort();
      }
    }
  }
  async function streamInput(body: ReadableStream<Uint8Array>) {
    const init = {
      method: "POST",
      headers: {
        Authorization: `Basic ${btoa("root:")}`,
        "Connect-Protocol-Version": "1",
        "Content-Type": "application/connect+proto",
      },
      body,
      duplex: "half",
      signal: abort.signal,
    };
    const response = await request("/process.Process/StreamInput", init);
    if (!response.ok || !response.body) {
      throw new Error(`E2B StreamInput (${response.status}): ${await response.text()}`);
    }
    let acknowledged = false;
    for await (const frame of envelopes(response.body, "StreamInput")) {
      if (acknowledged || frame.length) {
        throw new Error("Invalid E2B upload response");
      }
      acknowledged = true;
    }
    if (!acknowledged) {
      throw new Error("Missing E2B upload response");
    }
  }
  function proxyPipe() {
    type BurstState =
      | { readonly kind: "idle" }
      | {
          readonly kind: "open";
          readonly writer: WritableStreamDefaultWriter<Uint8Array>;
          size: number;
          readonly sent: Promise<void>;
          idleTimer?: ReturnType<typeof setTimeout>;
        }
      | { readonly kind: "flushing"; readonly done: Promise<void> }
      | { readonly kind: "closing" }
      | { readonly kind: "closed" };
    let burst: BurstState = { kind: "idle" };
    function flush(): Promise<void> {
      if (burst.kind === "open") {
        clearTimeout(burst.idleTimer);
        const { writer, sent } = burst;
        let done: Promise<void> = Promise.resolve();
        done = Promise.all([writer.close(), sent])
          .then(() => undefined)
          .finally(() => {
            if (burst.kind === "flushing" && burst.done === done) {
              burst = { kind: "idle" };
            }
          });
        void done.catch(fail);
        burst = { kind: "flushing", done };
        return done;
      }
      if (burst.kind === "flushing") {
        return burst.done;
      }
      return Promise.resolve();
    }
    async function write(bytes: Uint8Array) {
      if (burst.kind === "closing" || burst.kind === "closed") {
        throw new Error("E2B stdin closed");
      }
      if (burst.kind === "open") {
        clearTimeout(burst.idleTimer);
        burst.idleTimer = undefined;
        if (burst.size + bytes.length > STREAM_BYTES) {
          await flush();
        }
      }
      if (burst.kind === "flushing") {
        await burst.done;
      }
      if (burst.kind === "idle") {
        abort.signal.throwIfAborted();
        const { readable, writable } = new TransformStream<Uint8Array, Uint8Array>();
        const writer = writable.getWriter();
        const sent = streamInput(readable).then(() => {
          if (burst.kind === "open" && burst.writer === writer) {
            throw new Error("Premature E2B upload response");
          }
        });
        void sent.catch(fail);
        burst = { kind: "open", writer, size: 0, sent };
        await Promise.race([writer.write(startFrame(process.pid)), sent]);
      }
      if (burst.kind !== "open") {
        throw new Error("E2B stdin closed");
      }
      burst.size += bytes.length;
      await Promise.race([burst.writer.write(dataFrame(bytes)), burst.sent]);
      if (burst.kind === "open") {
        // agent-default (not a user rule): 2026-12-30 — finish quiet bursts even behind a buffering HTTP proxy.
        burst.idleTimer = setTimeout(() => {
          void flush();
        }, 25);
      }
    }
    return new WritableStream<Uint8Array>({
      async write(bytes: Uint8Array) {
        for (let i = 0; i < bytes.length; i += INPUT_BYTES) {
          await write(bytes.subarray(i, i + INPUT_BYTES));
        }
      },
      async close() {
        await flush();
        if (burst.kind === "closed") {
          return;
        }
        burst = { kind: "closing" };
        if (phase !== "finished") {
          await rpc("CloseStdin", { process });
        }
        burst = { kind: "closed" };
      },
      abort() {
        if (burst.kind === "open") {
          clearTimeout(burst.idleTimer);
        }
        burst = { kind: "closed" };
        abort.abort();
        kill();
      },
    });
  }
  async function upload(source: ReadableStream<Uint8Array>) {
    const reader = source.pipeThrough(batches(), { signal: abort.signal }).getReader();
    try {
      let chunk = await reader.read();
      while (!chunk.done) {
        let size = 0;
        const body = new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(startFrame(process.pid));
          },
          async pull(controller) {
            if (!chunk.done) {
              size += chunk.value.byteLength;
              controller.enqueue(dataFrame(chunk.value));
              chunk = await reader.read();
            }
            if (chunk.done || size >= STREAM_BYTES) {
              controller.close();
            }
          },
        });
        await streamInput(body);
      }
      if (phase !== "finished") {
        await rpc("CloseStdin", { process });
      }
    } finally {
      reader.releaseLock();
    }
  }
  const input =
    stdin !== "pipe"
      ? null
      : options.proxyInput
        ? proxyPipe()
        : new WritableStream<Uint8Array>({
            async write(bytes: Uint8Array) {
              if (phase === "finished") {
                throw new Error("E2B stdin closed");
              }
              for (let i = 0; i < bytes.length; i += INPUT_BYTES) {
                const data = Buffer.from(bytes.subarray(i, i + INPUT_BYTES)).toString("base64");
                await rpc("SendInput", { process, input: { stdin: data } });
              }
            },
            async close() {
              if (phase !== "finished") {
                await rpc("CloseStdin", { process });
              }
            },
            abort: kill,
          });
  signal?.addEventListener("abort", kill, { once: true });
  if (signal?.aborted) {
    kill();
  }
  const exitCode = readOutput();
  if (stdin && stdin !== "pipe") {
    void upload(stdin).catch(fail);
  }
  return {
    stdin: input,
    stdout: out.stream,
    stderr: err?.stream ?? null,
    exitCode,
    kill,
    async output() {
      const [stdout, stderr, code] = await Promise.all([
        new Response(out.stream).arrayBuffer(),
        new Response(err?.stream).arrayBuffer(),
        exitCode,
      ]);
      return { stdout, stderr, exitCode: code };
    },
  };
}
