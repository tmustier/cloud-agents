import { describe, expect, it, onTestFinished, vi } from "vite-plus/test";
import { parseJsonObject } from "../src/parse.ts";
import { sailboxExec } from "../src/sailbox-process.ts";

function guest(accepted: Array<number> = []) {
  let controller: ReadableStreamDefaultController<Uint8Array>;
  const wire = new ReadableStream<Uint8Array>({
    start(c) {
      controller = c;
    },
  });
  const writes: Array<Buffer> = [];
  let id = "";
  let offset = 0;
  let kills = 0;
  const commands: Array<ReturnType<typeof parseJsonObject>> = [];
  function emit(text: string) {
    controller.enqueue(Buffer.from(text));
  }
  async function request(path: string, init: RequestInit) {
    const data = Buffer.from(await new Response(init.body).arrayBuffer());
    if (path === "/exec") {
      expect(init.method).toBe("POST");
      const command = parseJsonObject(data.toString());
      commands.push(command);
      id = String(command.idempotency_key);
      expect(id).toMatch(/^[a-f0-9-]{36}$/);
      emit('{"type":"star');
      emit(`ted","exec_request_id":"${id}"}\n`);
      init.signal?.addEventListener("abort", () => controller.error(init.signal?.reason));
      return new Response(wire);
    }
    if (path === `/exec/${id}/cancel`) {
      expect(init.method).toBe("POST");
      expect(parseJsonObject(data.toString())).toEqual({ force: true });
      kills++;
      return Response.json({});
    }
    expect(init.method).toBe("PUT");
    expect(new Headers(init.headers).get("Content-Type")).toBe("application/octet-stream");
    expect(path).toBe(`/exec/${id}/stdin?offset=${offset}&eof=${!data.length}`);
    const n = accepted.shift() ?? data.length;
    writes.push(data.subarray(0, n));
    offset += n;
    if (!data.length) {
      emit('{"type":"exit","return_code":0}\n');
    }
    return Response.json({ accepted_through: offset });
  }
  return { request, emit, writes, commands, kills: () => kills, close: () => controller.close() };
}

describe("Sailbox execution", () => {
  it("preserves argv, cwd, env, interleaved binary output and nonzero exit across NDJSON boundaries", async () => {
    const g = guest();
    const command = ["sh", "-c", "exit 23"];
    const proc = await sailboxExec(g.request, command, { cwd: "/tmp", env: { VAR: "literal $" } });
    expect(proc.stdin).toBeNull();
    expect(g.commands[0]).toMatchObject({
      command,
      cwd: "/tmp",
      env: { VAR: "literal $" },
      open_stdin: false,
    });
    g.emit('{"type":"stdout","seq":1,"data":"AP');
    g.emit(
      '8="}\n{"type":"heartbeat"}\n{"type":"stderr","seq":1,"data":"AQI="}\n{"type":"exit","return_code":23,"stdout_total_bytes":2}',
    );
    g.close();
    const result = await proc.output();
    expect(result.exitCode).toBe(23);
    expect(Buffer.from(result.stdout)).toEqual(Buffer.of(0, 255));
    expect(Buffer.from(result.stderr)).toEqual(Buffer.of(1, 2));
  });
  it("writes immediately before EOF, retrying only unaccepted bytes and discarding ignored stderr", async () => {
    const g = guest([0, 1]);
    const proc = await sailboxExec(g.request, ["cat"], { stdin: "pipe", stderr: "ignore" });
    expect(g.commands[0]).toMatchObject({ open_stdin: true, close_stdin_on_disconnect: true });
    expect(proc.stderr).toBeNull();
    const writer = proc.stdin?.getWriter();
    await writer?.write(Buffer.of(0, 255));
    expect(Buffer.concat(g.writes)).toEqual(Buffer.of(0, 255));
    g.emit('{"type":"stderr","seq":1,"data":"AQI="}\n{"type":"stdout","seq":1,"data":"AP8="}\n');
    expect((await proc.stdout?.getReader().read())?.value).toEqual(Buffer.of(0, 255));
    await writer?.close();
    expect(await proc.exitCode).toBe(0);
  });
  it("batches stream chunks, splits large writes and sends one empty EOF", async () => {
    const g = guest();
    const data = Buffer.alloc(524_300, 128);
    const stdin = new ReadableStream<Uint8Array>({
      start(c) {
        c.enqueue(data.subarray(0, 5));
        c.enqueue(data.subarray(5));
        c.close();
      },
    });
    const proc = await sailboxExec(g.request, ["cat"], { stdin });
    expect(proc.stdin).toBeNull();
    expect(await proc.exitCode).toBe(0);
    expect(g.writes.map((b) => b.length)).toEqual([262_144, 262_144, 12, 0]);
    expect(Buffer.concat(g.writes).equals(data)).toBe(true);
  });
  it("sends one force cancel and reports the actual exit", async () => {
    const g = guest();
    const abort = new AbortController();
    const proc = await sailboxExec(g.request, ["sleep", "30"], { signal: abort.signal });
    abort.abort();
    proc.kill();
    g.emit('{"type":"exit","return_code":137}\n');
    expect(await proc.exitCode).toBe(137);
    expect(g.kills()).toBe(1);
  });
  it("fails and cancels on impossible input acknowledgement", async () => {
    const g = guest([99]);
    const proc = await sailboxExec(g.request, ["cat"], {
      stdin: new ReadableStream<Uint8Array>({
        start(c) {
          c.enqueue(Buffer.of(1));
          c.close();
        },
      }),
    });
    await expect(proc.exitCode).rejects.toThrow("acknowledgement");
    expect(g.kills()).toBe(1);
  });
  it("shows where output was lost to a caller that asks, and goes on", async () => {
    const g = guest();
    const proc = await sailboxExec(g.request, ["cat"], { marksLoss: true });
    g.emit('{"type":"stdout","seq":1,"data":"YQ=="}\n{"type":"stdout","seq":2,"data":""}\n');
    g.emit('{"type":"stdout","seq":9,"data":"Yg=="}\n{"type":"stderr","seq":3,"data":"Yw=="}\n');
    g.emit('{"type":"stdout","seq":10,"data":"ZA=="}\n');
    g.emit('{"type":"exit","return_code":0,"stdout_total_bytes":99,"stderr_total_bytes":3}\n');
    g.close();
    const chunks: Array<string> = [];
    for await (const chunk of proc.stdout ?? []) {
      chunks.push(Buffer.from(chunk).toString());
    }
    expect(chunks).toEqual(["a", "", "b", "d"]);
    expect(await proc.exitCode).toBe(0);
  });
  it.each(["error", "end"])(
    "follows a command again whose stream broke off (%s), from what it had",
    async (kind) => {
      vi.useFakeTimers();
      onTestFinished(() => void vi.useRealTimers());
      const asked: Array<ReturnType<typeof parseJsonObject>> = [];
      const streams: Array<ReadableStreamDefaultController<Uint8Array>> = [];
      const answers = [undefined, new Error("offline"), new Response(null, { status: 503 })];
      const request = async (path: string, init: RequestInit) => {
        if (path.endsWith("/cancel")) {
          return Response.json({});
        }
        const exec = parseJsonObject(await new Response(init.body).text());
        asked.push(exec);
        const answer = answers.shift();
        if (answer instanceof Error) {
          throw answer;
        }
        return (
          answer ??
          new Response(
            new ReadableStream<Uint8Array>({
              start(controller) {
                streams.push(controller);
                const started = { type: "started", exec_request_id: exec.idempotency_key };
                controller.enqueue(Buffer.from(`${JSON.stringify(started)}\n`));
              },
            }),
          )
        );
      };
      const emit = (...events: Array<object>) => {
        for (const event of events) {
          streams.at(-1)?.enqueue(Buffer.from(`${JSON.stringify(event)}\n`));
        }
      };
      const proc = await sailboxExec(request, ["cat"], { marksLoss: true });
      emit(
        { type: "stdout", seq: 1, data: "YQ==" },
        { type: "stderr", seq: 1, data: "YQ==" },
        { type: "stdout", seq: 2, data: "YQ==" },
      );
      await vi.advanceTimersByTimeAsync(1);
      if (kind === "end") {
        streams[0]?.close();
      } else {
        streams[0]?.error(new Error("disconnected prematurely"));
      }
      await vi.advanceTimersByTimeAsync(5000);
      expect(asked).toHaveLength(4);
      expect(asked[3]).toEqual({ ...asked[0], stdout_resume_seq: 2, stderr_resume_seq: 1 });
      emit({ type: "stdout", seq: 5, data: "Yg==" }, { type: "exit", return_code: 3 });
      const { stdout, exitCode } = await proc.output();
      expect(Buffer.from(stdout).toString()).toBe("aab");
      expect(exitCode).toBe(3);
    },
  );
  it("gives up on a stream that it can't follow again", async () => {
    vi.useFakeTimers();
    onTestFinished(() => void vi.useRealTimers());
    const g = guest();
    let execs = 0;
    const proc = await sailboxExec(
      async (path, init) => {
        if (path === "/exec" && execs++ > 0) {
          return new Response(null, { status: 404 });
        }
        return g.request(path, init);
      },
      ["cat"],
      { marksLoss: true },
    );
    const ended = expect(proc.output()).rejects.toThrow("Missing Sailbox process exit");
    g.close();
    await vi.advanceTimersByTimeAsync(60_000);
    await ended;
    expect(execs).toBeGreaterThan(2);
  });
  it("still fails on repeated output when losses are shown", async () => {
    const g = guest();
    const proc = await sailboxExec(g.request, ["cat"], { marksLoss: true });
    g.emit('{"type":"stdout","seq":1,"data":"YQ=="}\n{"type":"stdout","seq":1,"data":"YQ=="}\n');
    await expect(proc.output()).rejects.toThrow("expected sequence 2, received 1");
  });
  it.each([
    ["", "Missing Sailbox process exit"],
    ['{"type":"stdout","seq":2,"data":"YQ=="}', "Invalid Sailbox stdout"],
    ['{"type":"exit","return_code":0,"stdout_total_bytes":5}', "Truncated"],
    ['{"type":"error","error_code":"unavailable"}', "unavailable"],
    ['{"type":"exit"}', "Invalid Sailbox exit"],
  ])("rejects incomplete or failed streams: %s", async (line, message) => {
    const g = guest();
    const proc = await sailboxExec(g.request, ["true"]);
    g.emit(line);
    g.close();
    await expect(proc.output()).rejects.toThrow(message);
  });
});
