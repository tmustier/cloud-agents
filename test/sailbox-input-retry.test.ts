import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import { parseJsonObject } from "../src/parse";
import { sailboxRequest } from "../src/sailbox-api";
import { sailboxExec } from "../src/sailbox-process";
import type { OpenInput } from "../src/sailbox-stdin";

beforeEach(() => void vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] }));
afterEach(() => void vi.useRealTimers());
const ack = (accepted_through: number) => Response.json({ accepted_through });
const error = (status = 503, after?: string) =>
  new Response(null, { status, headers: after ? { "Retry-After": after } : {} });

async function guest(reply: (index: number) => Response, open?: OpenInput, rpc = false) {
  let wire: ReadableStreamDefaultController<Uint8Array>;
  const output = new ReadableStream<Uint8Array>({
    start(c) {
      wire = c;
    },
  });
  const puts: Array<[string, string]> = [];
  let kills = 0;
  let exec = "";
  const signal = new AbortController();
  const proc = await sailboxExec(
    async (path, init) => {
      if (path === "/exec") {
        exec = String(parseJsonObject(String(init.body)).idempotency_key);
        wire.enqueue(Buffer.from(`{"type":"started","exec_request_id":"${exec}"}\n`));
        if (!rpc) {
          init.signal?.addEventListener("abort", () => wire.error(init.signal?.reason));
        }
        return new Response(output);
      }
      if (path === `/exec/${exec}/cancel`) {
        kills++;
        if (rpc) {
          wire.enqueue(Buffer.from('{"type":"exit","return_code":137}\n'));
        }
        return Response.json({});
      }
      puts.push([path.replace(`/exec/${exec}/stdin?`, ""), await new Response(init.body).text()]);
      return reply(puts.length - 1);
    },
    ["cat"],
    { stdin: "pipe", signal: signal.signal },
    open,
  );
  if (!proc.stdin) {
    throw new Error("No stdin");
  }
  const exit = (code = 0) => wire.enqueue(Buffer.from(`{"type":"exit","return_code":${code}}\n`));
  return { proc, writer: proc.stdin.getWriter(), puts, kills: () => kills, exit, signal };
}

it("replays the last unacknowledged suffix and empty EOF at their original offsets", async () => {
  const g = await guest((i) => {
    if (i === 2) {
      throw new TypeError("response lost");
    }
    return [ack(1), error(), null, ack(3), error(504), ack(3)][i] ?? error(400);
  });
  const sent = g.writer.write(Buffer.from("abc"));
  const closed = g.writer.close();
  await vi.runAllTimersAsync();
  await Promise.all([sent, closed]);
  expect(g.puts).toEqual([
    ["offset=0&eof=false", "abc"],
    ...[1, 2, 3].map(() => ["offset=1&eof=false", "bc"]),
    ["offset=3&eof=true", ""],
    ["offset=3&eof=true", ""],
  ]);
  g.exit();
  expect(await g.proc.exitCode).toBe(0);
  expect(g.kills()).toBe(0);
});

it("uses the WebSocket's last ACK on HTTP fallback even if the first PUT fails", async () => {
  class Socket extends EventTarget<WebSocketEventMap> {
    accept() {}
    close() {}
    send() {
      this.dispatchEvent(new MessageEvent("message", { data: '{"accepted_through":2}' }));
      this.dispatchEvent(new MessageEvent("message", { data: '{"status":503}' }));
    }
  }
  const g = await guest(
    (i) => (i === 0 ? error(502) : ack(5)),
    async () => new Socket(),
  );
  const write = g.writer.write(Buffer.from("hello"));
  await vi.runAllTimersAsync();
  await write;
  expect(g.puts).toEqual([
    ["offset=2&eof=false", "llo"],
    ["offset=2&eof=false", "llo"],
  ]);
  g.exit();
  expect(await g.proc.exitCode).toBe(0);
});

it.each([429, 503])("honours Retry-After on %i", async (status) => {
  const g = await guest((i) => (i === 0 ? error(status, "2") : ack(0)));
  const close = g.writer.close();
  await vi.advanceTimersByTimeAsync(1999);
  expect(g.puts).toHaveLength(1);
  await vi.advanceTimersByTimeAsync(1);
  await close;
  expect(g.puts).toHaveLength(2);
  g.exit();
  expect(await g.proc.exitCode).toBe(0);
});

it.each(["kill", "signal", "writer", "exit"])(
  "stops a pending retry immediately on %s",
  async (how) => {
    const g = await guest(() => error(503, "5"));
    const write = expect(g.writer.write(Buffer.from("a"))).rejects.toThrow();
    await vi.advanceTimersByTimeAsync(0);
    expect(g.puts).toHaveLength(1);
    if (how === "signal") {
      g.signal.abort();
    }
    if (how === "writer") {
      await g.writer.abort();
    }
    if (how === "kill") {
      g.proc.kill();
    }
    g.exit(137);
    await write;
    expect(await g.proc.exitCode).toBe(137);
    expect(vi.getTimerCount()).toBe(0);
    expect(g.puts).toHaveLength(1);
    expect(g.kills()).toBe(how === "exit" ? 0 : 1);
  },
);

it.each([409, 429, 503])(
  "fails once on terminal response or exhausted retries (%i)",
  async (status) => {
    const g = await guest(() => error(status));
    const message = `Sailbox stdin (${status})`;
    const failed = Promise.all([
      expect(g.writer.close()).rejects.toThrow(message),
      expect(g.proc.exitCode).rejects.toThrow(message),
    ]);
    await vi.runAllTimersAsync();
    await failed;
    expect(g.puts).toHaveLength(status === 503 ? 7 : 1);
    expect(g.kills()).toBe(1);
  },
);

it.each(["2", "Bearer private"])(
  "passes only numeric Retry-After through Egress (%s)",
  async (after) => {
    const response = await sailboxRequest(
      "agent",
      {
        action: "process",
        id: "sb_a",
        request: new Request("https://guest.internal/exec/abc/stdin?offset=0&eof=true", {
          method: "PUT",
        }),
      },
      { sailboxAccess: async () => "sb_a", sailboxKey: async () => "private" },
      async () =>
        new Response("private", {
          status: 503,
          headers: { "Retry-After": after, "X-Info": "private" },
        }),
    );
    expect([...response.headers]).toEqual(after === "2" ? [["retry-after", "2"]] : []);
    expect(await response.text()).toBe("");
  },
);

it("keeps the stdin failure when RPC strips the abort signal and force-cancel delivers an exit", async () => {
  const g = await guest(() => error(503), undefined, true);
  const failed = Promise.all([
    expect(g.writer.write(Buffer.from("x"))).rejects.toThrow("Sailbox stdin (503)"),
    expect(g.proc.exitCode).rejects.toThrow("Sailbox stdin (503)"),
  ]);
  await vi.runAllTimersAsync();
  await failed;
  expect(g.kills()).toBe(1);
});

it("keeps the real exit when a buffered upload is killed during backoff", async () => {
  const output = new TransformStream<Uint8Array, Uint8Array>();
  const wire = output.writable.getWriter();
  let puts = 0;
  const proc = await sailboxExec(
    async (path, init) => {
      if (path === "/exec") {
        const exec = parseJsonObject(String(init.body)).idempotency_key;
        void wire.write(Buffer.from(`{"type":"started","exec_request_id":"${exec}"}\n`));
        return new Response(output.readable);
      }
      if (path.endsWith("/cancel")) {
        return Response.json({});
      }
      puts++;
      return error();
    },
    ["cat"],
    {
      stdin: new ReadableStream<Uint8Array>({
        start(c) {
          c.enqueue(Buffer.from("abc"));
          c.close();
        },
      }),
    },
  );
  await vi.advanceTimersByTimeAsync(0);
  proc.kill();
  await vi.advanceTimersByTimeAsync(0);
  await wire.write(Buffer.from('{"type":"exit","return_code":137}\n'));
  expect(await proc.exitCode).toBe(137);
  expect(puts).toBe(1);
});
