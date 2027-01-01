import type { Context } from "@earendil-works/chord/context";
import type { ToolExecutionApi, ToolExecutionResult } from "@earendil-works/pi-durable";
import { FileError, getOrThrow } from "@earendil-works/pi-durable/env";
import {
  createReadTool,
  DEFAULT_IMAGE_LIMITS,
  imageLimits,
} from "@earendil-works/pi-durable/tools";
import type { ImageLimits, ReadToolInput } from "@earendil-works/pi-durable/tools";
import type { Connection } from "@earendil-works/pi-env";
import { arr, compile, int, lit, obj, oneOf, opt, str, union } from "@earendil-works/pi-schema";
import { parseJsonObject } from "./parse";
import prepare from "./read-image.py?raw";
import reader from "./runner-read.mjs?bundle";

const input = compile(createReadTool().parameters);
const diagnostics = arr(
  obj({ severity: oneOf(["error", "warn", "info"]), code: opt(str()), message: str() }),
);
const header = compile(
  union([
    obj({ error: str() }),
    obj({ isError: lit(true), diagnostics }),
    obj({ text: str(), diagnostics, details: opt(obj({}, { open: true })) }),
    obj({
      size: int({ minimum: 1 }),
      mimeType: oneOf(["image/jpeg", "image/png", "image/gif", "image/webp"]),
      diagnostics,
      details: opt(obj({}, { open: true })),
    }),
  ]),
);

// agent-default (not a user rule): 2026-12-28 — space for 50 KiB of JSON-escaped text, diagnostics and a path.
const MAX_HEADER = 512 * 1024;
// agent-default (not a user rule): 2026-12-28 — on a live Worker a single event-loop turn split four parallel reads into two processes.
const COLLECT_MS = 10;
// agent-default (not a user rule): 2027-01-01 — shorter coalescing window once a persistent node read worker is warm.
const WARM_COLLECT_MS = 2;
// agent-default (not a user rule): 2027-01-01 — chunk stdin writes below pi-env's 16 MiB frame limit.
const WRITE_CHUNK = 1024 * 1024;

type Request = {
  args: ReadToolInput;
  preparation?: { region: unknown; limits: ImageLimits };
  model?: { id: string; input: Array<string>; inputLimits: { images: { resize: ImageLimits } } };
};

type Waiting = {
  request: Request;
  signal?: AbortSignal;
  resolve: (reply: ToolExecutionResult | undefined) => void;
  reject: (error: Error) => void;
};

type ResponseParseState =
  | { readonly kind: "header"; readonly pieces: Array<Uint8Array>; length: number }
  | {
      readonly kind: "image";
      readonly pieces: Array<Uint8Array>;
      length: number;
      readonly size: number;
      readonly result: (data: string) => ToolExecutionResult;
    };

type ReadWorker = {
  readonly connection: Connection;
  readonly cwd: string | undefined;
  readonly cancel: AbortController;
  readonly waiting: Array<Waiting>;
  id: number | undefined;
  session: number | undefined;
  started: boolean;
  alive: boolean;
  onSettled: () => void;
  onClosed: () => void;
};

function responses(waiting: Array<Waiting>, onSettled?: () => void) {
  let state: ResponseParseState = { kind: "header", pieces: [], length: 0 };
  return (bytes: Uint8Array) => {
    while (bytes.length > 0) {
      const next = waiting[0];
      if (!next) {
        throw new Error("Unexpected runner read result");
      }
      const end = state.kind === "image" ? state.size - state.length : bytes.indexOf(10);
      const count = end < 0 ? bytes.length : Math.min(end, bytes.length);
      state.pieces.push(bytes.subarray(0, count));
      state.length += count;
      if (state.kind === "header" && state.length > MAX_HEADER) {
        throw new Error("Runner read header too long");
      }
      if (count !== end) {
        return;
      }
      const body = Buffer.concat(state.pieces, state.length);
      bytes = bytes.subarray(count + (state.kind === "image" ? 0 : 1));
      if (state.kind === "image") {
        next.resolve(state.result(body.toString("base64")));
        state = { kind: "header", pieces: [], length: 0 };
      } else {
        const result = parseJsonObject(body.toString("utf8"));
        if (!header.check(result)) {
          throw new Error("Invalid runner read result");
        }
        if ("error" in result) {
          next.reject(new Error(result.error));
          state = { kind: "header", pieces: [], length: 0 };
        } else if ("isError" in result) {
          next.resolve({ output: [], isError: true, diagnostics: result.diagnostics });
          state = { kind: "header", pieces: [], length: 0 };
        } else if ("text" in result) {
          const { text, ...rest } = result;
          next.resolve({
            ...rest,
            output: text === "" ? [] : [{ type: "text", text }],
            structuredOutput: text,
          });
          state = { kind: "header", pieces: [], length: 0 };
        } else {
          const { size, mimeType, ...rest } = result;
          const limits = next.request.model?.inputLimits.images.resize ?? DEFAULT_IMAGE_LIMITS;
          if (Math.ceil(size / 3) * 4 > limits.maxBytes) {
            throw new Error("Runner image exceeds model limit");
          }
          state = {
            kind: "image",
            pieces: [],
            length: 0,
            size,
            result: (data) => {
              const block = { type: "image", mimeType, data } as const;
              return { ...rest, output: [block], structuredOutput: block };
            },
          };
          continue;
        }
      }
      waiting.shift();
      onSettled?.();
    }
  };
}

function settleUnfinished(items: ReadonlyArray<Waiting>) {
  for (const item of items) {
    if (item.signal?.aborted) {
      item.reject(new FileError("aborted", "aborted", item.request.args.path));
    } else {
      item.resolve(undefined);
    }
  }
}

async function readPreparedBatch(
  connection: Connection,
  cwd: string | undefined,
  waiting: Array<Waiting>,
): Promise<void> {
  const cancel = new AbortController();
  // Pi aborts each invocation's signal as soon as it settles, while the same process is still reading its siblings.
  const stop = () => {
    if (waiting.some(({ signal }) => signal?.aborted)) {
      cancel.abort();
    }
  };
  const signals = new Set(waiting.map(({ signal }) => signal));
  for (const signal of signals) {
    signal?.addEventListener("abort", stop, { once: true });
  }
  try {
    const info = await connection.info(cancel.signal);
    if (!info.features?.includes("process")) {
      return;
    }
    const receive = responses(waiting);
    const batch = JSON.stringify(waiting.map(({ request }) => request));
    // pi-env's `exec` decodes output as UTF-8. Only `process` keeps the image bytes intact.
    await connection.request(
      "process",
      {
        cwd: cwd ?? info.cwd,
        argv: [
          "sh",
          "-c",
          'if [ -x /usr/local/bin/read-image ]; then exec /usr/local/bin/read-image "$2"; else exec python3 -I -c "$1" "$2"; fi',
          "sh",
          prepare,
          batch,
        ],
        inheritEnv: true,
      },
      {
        signal: cancel.signal,
        onEvent: (event, bytes) => {
          if (event.kind === "output" && event.stream === "stdout" && !cancel.signal.aborted) {
            try {
              receive(bytes);
            } catch {
              cancel.abort();
            }
          }
        },
      },
    );
  } catch {
    cancel.abort();
  } finally {
    for (const signal of signals) {
      signal?.removeEventListener("abort", stop);
    }
    settleUnfinished(waiting);
  }
}

function isWarmWorker(
  worker: ReadWorker | undefined,
  connection: Connection,
  cwd: string | undefined,
): boolean {
  return (
    worker !== undefined &&
    worker.alive &&
    worker.started &&
    worker.id !== undefined &&
    worker.session !== undefined &&
    worker.connection === connection &&
    worker.cwd === cwd
  );
}

function takeLive(group: Array<Waiting>): Array<Waiting> {
  const live = group.filter((item) => {
    if (item.signal?.aborted) {
      item.reject(new FileError("aborted", "aborted", item.request.args.path));
      return false;
    }
    return true;
  });
  group.length = 0;
  return live;
}

async function spawnReadWorker(
  connection: Connection,
  cwd: string | undefined,
  live: Array<Waiting>,
): Promise<ReadWorker | undefined> {
  const cancel = new AbortController();
  const waiting = [...live];
  let remaining = waiting.length;
  const batchDone = Promise.withResolvers<void>();
  const worker: ReadWorker = {
    connection,
    cwd,
    cancel,
    waiting,
    id: undefined,
    session: undefined,
    started: false,
    alive: true,
    onSettled: () => {
      remaining--;
      if (remaining === 0) {
        batchDone.resolve();
      }
    },
    onClosed: () => {
      batchDone.resolve();
    },
  };
  // Pi aborts each invocation's signal as soon as it settles, while the same process is still reading its siblings.
  const stop = () => {
    if (worker.waiting.some(({ signal }) => signal?.aborted)) {
      cancel.abort();
    }
  };
  const signals = new Set(live.map(({ signal }) => signal));
  for (const signal of signals) {
    signal?.addEventListener("abort", stop, { once: true });
  }
  stop();
  try {
    const info = await connection.info(cancel.signal);
    if (!info.features?.includes("process")) {
      worker.alive = false;
      settleUnfinished(worker.waiting.splice(0));
      return undefined;
    }
    const receive = responses(worker.waiting, () => worker.onSettled());
    const batch = JSON.stringify(live.map(({ request }) => request));
    // pi-env's `exec` decodes output as UTF-8. Only `process` keeps the image bytes intact.
    void connection
      .request(
        "process",
        {
          cwd: cwd ?? info.cwd,
          argv: ["node", "--input-type=module", "-e", reader, "--", batch, "--serve"],
          inheritEnv: true,
        },
        {
          signal: cancel.signal,
          onStart: (id, session) => {
            worker.id = id;
            worker.session = session;
          },
          onEvent: (event, bytes) => {
            if (event.kind === "started") {
              worker.started = true;
            } else if (
              event.kind === "output" &&
              event.stream === "stdout" &&
              !cancel.signal.aborted
            ) {
              try {
                receive(bytes);
              } catch {
                cancel.abort();
              }
            }
          },
        },
      )
      .catch(() => {
        cancel.abort();
      })
      .finally(() => {
        worker.alive = false;
        settleUnfinished(worker.waiting.splice(0));
        worker.onClosed();
      });
    await batchDone.promise;
    return worker.alive ? worker : undefined;
  } catch {
    cancel.abort();
    worker.alive = false;
    settleUnfinished(worker.waiting.splice(0));
    return undefined;
  } finally {
    for (const signal of signals) {
      signal?.removeEventListener("abort", stop);
    }
  }
}

async function runOnWarmWorker(
  worker: ReadWorker,
  live: Array<Waiting>,
): Promise<ReadWorker | "retry" | undefined> {
  if (worker.id === undefined || worker.session === undefined || !worker.alive) {
    return "retry";
  }
  const done = new Set<Waiting>();
  let remaining = live.length;
  const batchDone = Promise.withResolvers<void>();
  worker.onSettled = () => {
    remaining--;
    if (remaining === 0) {
      batchDone.resolve();
    }
  };
  worker.onClosed = () => {
    batchDone.resolve();
  };
  const proxied: Array<Waiting> = live.map((item) => ({
    request: item.request,
    signal: item.signal,
    resolve: (reply) => {
      if (reply !== undefined) {
        done.add(item);
        item.resolve(reply);
      }
    },
    reject: (error) => {
      if (worker.alive || item.signal?.aborted) {
        done.add(item);
        item.reject(error);
      }
    },
  }));
  worker.waiting.push(...proxied);
  const stop = () => {
    if (worker.waiting.some(({ signal }) => signal?.aborted)) {
      worker.cancel.abort();
    }
  };
  const signals = new Set(live.map(({ signal }) => signal));
  for (const signal of signals) {
    signal?.addEventListener("abort", stop, { once: true });
  }
  stop();
  try {
    const payload = new TextEncoder().encode(
      `${JSON.stringify(live.map(({ request }) => request))}\n`,
    );
    for (let offset = 0; offset < payload.length; offset += WRITE_CHUNK) {
      await worker.connection.request(
        "processWrite",
        { target: worker.id },
        { session: worker.session, payload: payload.subarray(offset, offset + WRITE_CHUNK) },
      );
    }
    await batchDone.promise;
  } catch {
    worker.cancel.abort();
    await batchDone.promise;
  } finally {
    for (const signal of signals) {
      signal?.removeEventListener("abort", stop);
    }
  }
  if (remaining === 0) {
    return worker.alive ? worker : undefined;
  }
  if (done.size === 0 && !live.some(({ signal }) => signal?.aborted)) {
    return "retry";
  }
  settleUnfinished(live.filter((item) => !done.has(item)));
  return undefined;
}

/** One persistent worker per connection for ordinary reads. A result of undefined asks Pi to read over the remote filesystem instead. */
export function runnerReads(
  current: () => Connection | undefined,
  target: "runner" | "sandbox" = "runner",
) {
  let active: Promise<void> = Promise.resolve();
  let worker: ReadWorker | undefined;
  let queued:
    | {
        connection: Connection;
        cwd: string | undefined;
        ordinary: Array<Waiting>;
        prepared: Array<Waiting>;
      }
    | undefined;
  const runOrdinary = async (
    connection: Connection,
    cwd: string | undefined,
    live: Array<Waiting>,
  ) => {
    if (worker !== undefined && isWarmWorker(worker, connection, cwd)) {
      const result = await runOnWarmWorker(worker, live);
      if (result !== "retry") {
        worker = result;
        return;
      }
      worker = undefined;
      const fresh = takeLive(live);
      if (fresh.length === 0) {
        return;
      }
      worker = await spawnReadWorker(connection, cwd, fresh);
      return;
    }
    if (worker !== undefined) {
      worker.cancel.abort();
      worker = undefined;
    }
    worker = await spawnReadWorker(connection, cwd, live);
  };
  return async (
    args: unknown,
    api: ToolExecutionApi,
    context: Context,
    preparation?: { region: unknown },
  ): Promise<ToolExecutionResult | undefined> => {
    context.abortSignal?.throwIfAborted();
    const sandbox = target === "sandbox" ? api.env : undefined;
    if (preparation && !sandbox) {
      return undefined;
    }
    const connection = current();
    const cwd = sandbox?.cwd;
    if (!connection || !input.check(args)) {
      return undefined;
    }
    const ref = (await api.agent(context)).model;
    const model = ref && api.models.getModel(ref.provider, ref.modelId);
    const { path, offset, limit } = args;
    const absolute =
      preparation && sandbox ? getOrThrow(await sandbox.absolutePath(path, context)) : path;
    const request = {
      args: { path: absolute, offset, limit },
      preparation: preparation && { ...preparation, limits: imageLimits(model) },
      model: model && {
        id: model.id,
        input: model.input,
        inputLimits: { images: { resize: imageLimits(model) } },
      },
    };
    if (queued?.connection !== connection || queued.cwd !== cwd) {
      const batch = {
        connection,
        cwd,
        ordinary: new Array<Waiting>(),
        prepared: new Array<Waiting>(),
      };
      const delay =
        !preparation && isWarmWorker(worker, connection, cwd) ? WARM_COLLECT_MS : COLLECT_MS;
      queued = batch;
      active = active.then(async () => {
        await new Promise<void>((resolve) => {
          setTimeout(resolve, delay);
        });
        if (queued === batch) {
          queued = undefined;
        }
        const ordinary = takeLive(batch.ordinary);
        const prepared = takeLive(batch.prepared);
        const tasks: Array<Promise<void>> = [];
        if (ordinary.length > 0) {
          tasks.push(runOrdinary(connection, cwd, ordinary));
        }
        if (prepared.length > 0) {
          tasks.push(readPreparedBatch(connection, cwd, prepared));
        }
        await Promise.all(tasks);
      });
    }
    const reply = Promise.withResolvers<ToolExecutionResult | undefined>();
    (preparation ? queued.prepared : queued.ordinary).push({
      request,
      signal: context.abortSignal,
      resolve: reply.resolve,
      reject: reply.reject,
    });
    return reply.promise;
  };
}
