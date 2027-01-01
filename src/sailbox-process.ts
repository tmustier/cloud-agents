import { sailboxInput } from "./sailbox-stdin";
import type { OpenInput } from "./sailbox-stdin";
import { formatError, parseJsonObject } from "./parse";
import { outputPipe } from "./process-output";
import { ProcessOutputError } from "./sandbox-machine";
import type { MachineProcess, ProcessOptions } from "./sandbox-machine";

// agent-default (not a user rule): 2027-01-01 — waits before following a command again whose stream broke off. Sail
// closes its input ten seconds after the stream ended.
const FOLLOW_MS = [0, 250, 1000, 2000, 4000];

// https://docs.sailresearch.com/sailboxes-http-api#stream-standard-input
const WRITE_BYTES = 256 * 1024;

async function* events(body: ReadableStream<unknown>) {
  const decoder = new TextDecoder();
  let pending = "";
  for await (const chunk of body) {
    if (!ArrayBuffer.isView(chunk)) {
      throw new Error("Invalid Sailbox response bytes");
    }
    const lines = (pending + decoder.decode(chunk, { stream: true })).split("\n");
    pending = lines.pop() ?? "";
    for (const line of lines) {
      if (line.trim()) {
        yield parseJsonObject(line);
      }
    }
  }
  pending += decoder.decode();
  if (pending.trim()) {
    yield parseJsonObject(pending);
  }
}

export async function sailboxExec(
  request: (path: string, init: RequestInit) => Promise<Response>,
  argv: Array<string>,
  options: ProcessOptions = {},
  openInput?: OpenInput,
): Promise<MachineProcess> {
  if (!argv[0]) {
    throw new Error("Missing Sailbox executable");
  }
  const { env, cwd, signal, stdin } = options;
  signal?.throwIfAborted();
  const id = crypto.randomUUID();
  const abort = new AbortController();
  const headers = { "Content-Type": "application/json" };
  const command = {
    command: argv,
    cwd,
    env,
    open_stdin: !!stdin,
    close_stdin_on_disconnect: !!stdin,
    idempotency_key: id,
  };
  const open = async (resume?: Record<"stdout_resume_seq" | "stderr_resume_seq", number>) => {
    const response = await request("/exec", {
      method: "POST",
      headers,
      signal: abort.signal,
      body: JSON.stringify({ ...command, ...resume }),
    });
    if (!response.ok || !response.body) {
      throw new Error(`Sailbox exec (${response.status}): ${await response.text()}`);
    }
    const opened = events(response.body);
    const first = await opened.next();
    if (first.value?.type !== "started" || first.value.exec_request_id !== id) {
      await opened.return();
      throw new Error("Missing or mismatched Sailbox execution ID");
    }
    return opened;
  };
  let messages = await open();
  const stream = openInput && sailboxInput(openInput, id);
  const out = outputPipe();
  const err = options.stderr === "ignore" ? undefined : outputPipe();
  type ProcessPhase = "running" | "killing" | "finished";
  let phase: ProcessPhase = "running";
  const inputStop = new AbortController();
  function fail(error: unknown) {
    if (phase === "finished" || abort.signal.aborted) {
      return;
    }
    out.fail(error);
    err?.fail(error);
    abort.abort(error);
    kill();
  }
  async function cancel() {
    const result = await request(`/exec/${id}/cancel`, {
      method: "POST",
      headers,
      body: JSON.stringify({ force: true }),
    });
    if (!result.ok && result.status !== 404) {
      throw new Error(`Sailbox cancel (${result.status}): ${await result.text()}`);
    }
    await result.arrayBuffer();
  }
  function kill() {
    if (phase !== "running") {
      return;
    }
    phase = "killing";
    inputStop.abort();
    stream?.close();
    void cancel().catch(fail);
  }
  async function readOutput() {
    const bytes = { stdout: 0, stderr: 0 };
    const seq = { stdout: 0, stderr: 0 };
    let isLossy = false;
    /** Follows the command again, or not when that fails; its output may then begin after a gap. */
    async function followAgain(cause: unknown) {
      for (const delay of FOLLOW_MS) {
        await new Promise((resolve) => {
          setTimeout(resolve, delay);
        });
        if (phase !== "running") {
          return false;
        }
        try {
          messages = await open({ stdout_resume_seq: seq.stdout, stderr_resume_seq: seq.stderr });
        } catch {
          continue;
        }
        // oxlint-disable-next-line no-console -- Cloudflare Workers Observability ingests structured JSON from console.log.
        console.log(
          JSON.stringify({
            event: "sailbox_output_followed_again",
            exec: id,
            received: bytes.stdout,
            error: cause === undefined ? undefined : formatError(cause),
          }),
        );
        return true;
      }
      return false;
    }
    async function* lasting() {
      try {
        while (true) {
          let next;
          try {
            next = await messages.next();
          } catch (error) {
            if (!options.marksLoss || !(await followAgain(error))) {
              throw error;
            }
            continue;
          }
          if (!next.done) {
            yield next.value;
          } else if (!options.marksLoss || !(await followAgain(undefined))) {
            return;
          }
        }
      } finally {
        await messages.return();
      }
    }
    try {
      for await (const event of lasting()) {
        abort.signal.throwIfAborted();
        const { type, data, return_code: code } = event;
        if (type === "heartbeat") {
          continue;
        }
        if (type === "stdout" || type === "stderr") {
          const expected = ++seq[type];
          const pipe = type === "stdout" ? out : err;
          if (options.marksLoss && typeof event.seq === "number" && event.seq > expected) {
            seq[type] = event.seq;
            isLossy = true;
            await pipe?.write("");
          } else if (event.seq !== expected) {
            const received = typeof event.seq === "number" ? event.seq : "no numeric sequence";
            throw new ProcessOutputError(
              `Invalid Sailbox ${type} event: expected sequence ${expected}, received ${received} at byte ${bytes[type]}`,
            );
          }
          if (typeof data !== "string") {
            throw new ProcessOutputError(
              `Invalid Sailbox ${type} event: missing data at sequence ${expected}`,
            );
          }
          if (pipe && (data !== "" || !options.marksLoss)) {
            bytes[type] += await pipe.write(data);
          }
        } else if (type === "exit") {
          if (typeof code !== "number" || !Number.isInteger(code)) {
            throw new Error("Invalid Sailbox exit code");
          }
          if (
            !isLossy &&
            ((event.stdout_total_bytes ?? bytes.stdout) !== bytes.stdout ||
              (err && (event.stderr_total_bytes ?? bytes.stderr) !== bytes.stderr))
          ) {
            throw new ProcessOutputError("Truncated Sailbox output");
          }
          out.close();
          err?.close();
          return code;
        } else {
          throw new Error(
            `Sailbox process error: ${event.error_code ?? type}: ${event.message ?? event.error ?? "unexpected event"}`,
          );
        }
      }
      throw new Error("Missing Sailbox process exit");
    } catch (error) {
      fail(error);
      throw abort.signal.reason ?? error;
    } finally {
      phase = "finished";
      inputStop.abort();
      stream?.close();
      signal?.removeEventListener("abort", kill);
      if (stdin !== "pipe") {
        abort.abort();
      }
    }
  }
  async function waitForInput(ms: number) {
    const { signal } = inputStop;
    signal.throwIfAborted();
    await new Promise<void>((resolve) => {
      const timer = setTimeout(done, ms);
      function done() {
        clearTimeout(timer);
        signal.removeEventListener("abort", done);
        resolve();
      }
      signal.addEventListener("abort", done, { once: true });
    });
    signal.throwIfAborted();
  }
  async function putInput(body: Uint8Array, start: number, eof: boolean) {
    const path = `/exec/${id}/stdin?offset=${start}&eof=${eof}`;
    // agent-default (not a user rule): 2026-12-31 — eight seconds of backoff per unacknowledged PUT.
    let remaining = 8000;
    for (let backoff = 125; ; backoff *= 2) {
      inputStop.signal.throwIfAborted();
      let response: Response;
      try {
        response = await request(path, {
          method: "PUT",
          headers: { "Content-Type": "application/octet-stream" },
          body,
          signal: abort.signal,
        });
        if (response.ok) {
          return await response.text();
        }
      } catch (error) {
        if (backoff > remaining || (error instanceof Error && error.name === "AbortError")) {
          throw error;
        }
        remaining -= backoff;
        await waitForInput(backoff);
        continue;
      }
      await response.body?.cancel();
      // https://docs.sailresearch.com/sailboxes-http-api#errors
      const { status } = response;
      const after = response.headers.get("Retry-After");
      const seconds = after !== null && /^\d+$/.test(after) ? Number(after) : undefined;
      const delay = Math.max(backoff, (seconds ?? 0) * 1000);
      if (
        delay > remaining ||
        !([500, 502, 503, 504].includes(status) || (status === 429 && seconds !== undefined))
      ) {
        throw new Error(`Sailbox stdin (${status})`);
      }
      remaining -= delay;
      await waitForInput(delay);
    }
  }
  let offset = 0;
  async function writeInput(bytes: Uint8Array, eof: boolean) {
    const start = offset;
    const end = start + bytes.byteLength;
    if (stream && !eof) {
      offset = await stream.write(bytes, start);
      if (offset === end) {
        return;
      }
    }
    do {
      if (phase !== "running") {
        throw new Error("Sailbox stdin closed");
      }
      const body = bytes.subarray(offset - start, offset - start + WRITE_BYTES);
      const { accepted_through: next } = parseJsonObject(await putInput(body, offset, eof));
      if (
        typeof next !== "number" ||
        !Number.isSafeInteger(next) ||
        next < offset ||
        next > Math.max(stream?.sentThrough ?? 0, offset + body.byteLength)
      ) {
        throw new Error("Invalid Sailbox stdin acknowledgement");
      }
      if (next === offset && !eof) {
        // agent-default (not a user rule): 2026-12-30 — Sail asks for a short wait when its input buffer is full.
        await waitForInput(10);
      }
      offset = next;
    } while (offset < end);
  }
  async function send(bytes: Uint8Array, eof = false) {
    try {
      await writeInput(bytes, eof);
    } catch (error) {
      if (phase === "running") {
        fail(error);
      }
      throw error;
    }
  }
  const pending = stdin && stdin !== "pipe" ? new Uint8Array(WRITE_BYTES) : undefined;
  let buffered = 0;
  const input = stdin
    ? new WritableStream<Uint8Array>({
        start(controller) {
          if (stdin === "pipe") {
            controller.signal.addEventListener("abort", kill, { once: true });
          }
        },
        async write(bytes: Uint8Array) {
          if (!pending) {
            if (bytes.length) {
              await send(bytes);
            }
            return;
          }
          let i = 0;
          while (i < bytes.length) {
            const n = Math.min(bytes.length - i, WRITE_BYTES - buffered);
            pending.set(bytes.subarray(i, i + n), buffered);
            buffered += n;
            i += n;
            if (buffered === WRITE_BYTES) {
              await send(pending);
              buffered = 0;
            }
          }
        },
        async close() {
          if (pending && buffered) {
            await send(pending.subarray(0, buffered));
          }
          if (phase === "running") {
            await send(new Uint8Array(), true);
          }
        },
        abort: kill,
      })
    : null;
  signal?.addEventListener("abort", kill, { once: true });
  if (signal?.aborted) {
    kill();
  }
  const exitCode = readOutput();
  if (input && stdin && stdin !== "pipe") {
    void stdin.pipeTo(input, { signal: abort.signal }).catch((error: unknown) => {
      if (!inputStop.signal.aborted || error !== inputStop.signal.reason) {
        fail(error);
      }
    });
  }
  return {
    stdin: stdin === "pipe" ? input : null,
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
