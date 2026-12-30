import { describe, expect, it } from "vite-plus/test";
import { e2bExec } from "../src/e2b-process.ts";
import { isJsonObject, parseJsonObject } from "../src/parse.ts";

function frame(json: string, flags = 0) {
  const header = Buffer.alloc(5);
  header[0] = flags;
  header.writeUInt32BE(Buffer.byteLength(json), 1);
  return Buffer.concat([header, Buffer.from(json)]);
}
const start = frame('{"event":{"start":{"pid":42}}}');
const exit = frame('{"event":{"end":{"exited":true}}}');
const trailer = frame("{}", 2);

function envd() {
  const calls: Array<{ path: string; body: ReturnType<typeof parseJsonObject> }> = [];
  const { readable, writable } = new TransformStream<Uint8Array, Uint8Array>();
  const stream = writable.getWriter();
  async function request(path: string, init: RequestInit) {
    const data = Buffer.from(await new Response(init.body).arrayBuffer());
    const headers = new Headers(init.headers);
    expect(init.method).toBe("POST");
    expect(headers.get("authorization")).toBe("Basic cm9vdDo=");
    expect(headers.get("connect-protocol-version")).toBe("1");
    if (path === "/process.Process/Start") {
      expect(headers.get("content-type")).toBe("application/connect+json");
      expect(data[0]).toBe(0);
      expect(data.readUInt32BE(1)).toBe(data.length - 5);
      calls.push({ path, body: parseJsonObject(data.toString("utf8", 5)) });
      return new Response(readable);
    }
    if (path === "/process.Process/StreamInput") {
      expect(headers.get("content-type")).toBe("application/connect+proto");
      expect(data.subarray(0, 11)).toEqual(Buffer.of(0, 0, 0, 0, 6, 10, 4, 10, 2, 8, 42));
      let offset = 11;
      function readVarint() {
        let n = 0;
        let scale = 1;
        for (;;) {
          const byte = data.readUInt8(offset++);
          n += (byte & 127) * scale;
          if (byte < 128) {
            return n;
          }
          scale *= 128;
        }
      }
      let count = 0;
      while (offset < data.length) {
        expect(data.readUInt8(offset++)).toBe(0);
        const end = offset + 4 + data.readUInt32BE(offset);
        offset += 4;
        for (const field of [18, 18, 10]) {
          expect(data.readUInt8(offset++)).toBe(field);
          const length = readVarint();
          expect(offset + length).toBe(end);
        }
        const stdout = data.subarray(offset, end).toString("base64");
        await stream.write(frame(JSON.stringify({ event: { data: { stdout } } })));
        count++;
        offset = end;
      }
      calls.push({ path, body: { count } });
      return new Response(Buffer.concat([frame(""), trailer]));
    }
    expect(headers.get("content-type")).toBe("application/json");
    const body = parseJsonObject(data.toString());
    expect(body.process).toEqual({ pid: 42 });
    calls.push({ path, body });
    if (path === "/process.Process/SendInput" && isJsonObject(body.input)) {
      await stream.write(frame(JSON.stringify({ event: { data: { stdout: body.input.stdin } } })));
    } else if (path === "/process.Process/SendSignal") {
      await stream.write(Buffer.concat([frame('{"event":{"end":{"exitCode":-1}}}'), trailer]));
    } else if (path === "/process.Process/CloseStdin") {
      await stream.write(Buffer.concat([exit, trailer]));
    }
    return Response.json({});
  }
  return { request, calls, stream };
}

describe("E2B envd processes", () => {
  it("preserves argv, env, cwd, binary streams and nonzero status across split and joined envelopes", async () => {
    const { request, calls, stream } = envd();
    const proc = e2bExec(request, ["sh", "-c", "exit 23"], { cwd: "/tmp", env: { FOO: "a b" } });
    const wire = Buffer.concat([
      start,
      frame('{"event":{"keepalive":{}}}'),
      frame('{"event":{"data":{"stdout":"AP8="}}}'),
      frame('{"event":{"data":{"stderr":"AQI="}}}'),
      frame('{"event":{"end":{"exitCode":23,"error":"exit status 23"}}}'),
      trailer,
    ]);
    for (let i = 0; i < start.length + 1; i++) {
      await stream.write(wire.subarray(i, i + 1));
    }
    await stream.write(wire.subarray(start.length + 1));
    const result = await (await proc).output();
    expect(result.exitCode).toBe(23);
    expect([...new Uint8Array(result.stdout)]).toEqual([0, 255]);
    expect([...new Uint8Array(result.stderr)]).toEqual([1, 2]);
    expect(calls[0]?.body).toEqual({
      process: { cmd: "sh", args: ["-c", "exit 23"], envs: { FOO: "a b" }, cwd: "/tmp" },
      stdin: false,
    });
  });
  it("echoes interactive input before EOF and ignores stderr", async () => {
    const { request, calls, stream } = envd();
    const pending = e2bExec(request, ["cat"], { stdin: "pipe", stderr: "ignore" });
    await stream.write(start);
    const proc = await pending;
    expect(proc.stderr).toBeNull();
    expect(calls[0]?.body.stdin).toBe(true);
    const writer = proc.stdin?.getWriter();
    const reader = proc.stdout?.getReader();
    await stream.write(frame('{"event":{"data":{"stderr":"AA=="}}}'));
    await writer?.write(Uint8Array.of(255));
    expect((await reader?.read())?.value).toEqual(Buffer.of(255));
    await writer?.close();
    expect(await proc.exitCode).toBe(0);
    expect((await reader?.read())?.done).toBe(true);
  });
  it("streams proxy batches in order and waits for the burst acknowledgement before EOF", async () => {
    const { request, calls, stream } = envd();
    const acknowledged = Promise.withResolvers<void>();
    const pending = e2bExec(
      async (path, init) => {
        const response = await request(path, init);
        if (path.endsWith("/StreamInput")) {
          await acknowledged.promise;
        }
        return response;
      },
      ["cat"],
      { stdin: "pipe", proxyInput: true },
    );
    await stream.write(start);
    const proc = await pending;
    const writer = proc.stdin?.getWriter();
    const reader = proc.stdout?.getReader();
    for (let i = 0; i < 10; i++) {
      await writer?.write(Uint8Array.of(i, 255));
    }
    const closing = writer?.close();
    for (let i = 0; i < 10; i++) {
      expect((await reader?.read())?.value).toEqual(Buffer.of(i, 255));
    }
    expect(calls.map(({ path }) => path)).not.toContain("/process.Process/CloseStdin");
    acknowledged.resolve();
    await closing;
    expect(await proc.exitCode).toBe(0);
    expect(calls.slice(1)).toEqual([
      { path: "/process.Process/StreamInput", body: { count: 10 } },
      { path: "/process.Process/CloseStdin", body: { process: { pid: 42 } } },
    ]);
  });
  it("finishes isolated proxy replies without EOF even if the provider buffers requests", async () => {
    const { request, stream } = envd();
    const pending = e2bExec(request, ["cat"], { stdin: "pipe", proxyInput: true });
    await stream.write(start);
    const proc = await pending;
    const writer = proc.stdin?.getWriter();
    const reader = proc.stdout?.getReader();
    for (let i = 0; i < 2; i++) {
      await writer?.write(Uint8Array.of(i));
      expect((await reader?.read())?.value).toEqual(Buffer.of(i));
    }
    await writer?.close();
    expect(await proc.exitCode).toBe(0);
  });
  it("fails a blocked proxy write on early HTTP failure and kills the guest proxy", async () => {
    const { request, stream, calls } = envd();
    const pending = e2bExec(
      async (path, init) =>
        path.endsWith("/StreamInput")
          ? new Response("broken", { status: 500 })
          : request(path, init),
      ["cat"],
      { stdin: "pipe", proxyInput: true },
    );
    await stream.write(start);
    const proc = await pending;
    await Promise.all([
      expect(proc.stdin?.getWriter().write(Uint8Array.of(1))).rejects.toThrow("broken"),
      expect(proc.exitCode).rejects.toThrow("broken"),
    ]);
    expect(calls.at(-1)?.path).toBe("/process.Process/SendSignal");
  });
  it("does not abort an EOF acknowledgement overtaken by the exit event", async () => {
    const { request, stream } = envd();
    const release = Promise.withResolvers<void>();
    const pending = e2bExec(
      async (path, init) => {
        const response = await request(path, init);
        if (path.endsWith("/CloseStdin")) {
          await release.promise;
          init.signal?.throwIfAborted();
        }
        return response;
      },
      ["cat"],
      { stdin: "pipe" },
    );
    await stream.write(start);
    const proc = await pending;
    const closed = proc.stdin?.close();
    expect(await proc.exitCode).toBe(0);
    release.resolve();
    await closed;
  });
  it("stops the process on a failed input upload and reports the failure", async () => {
    const { request, stream, calls } = envd();
    const pending = e2bExec(
      async (path, init) =>
        path.endsWith("/StreamInput")
          ? new Response("broken pipe", { status: 500 })
          : request(path, init),
      ["cat"],
      { stdin: new Blob(["input"]).stream() },
    );
    await stream.write(start);
    const proc = await pending;
    await expect(proc.output()).rejects.toThrow("E2B StreamInput (500): broken pipe");
    await expect(proc.exitCode).rejects.toThrow("broken pipe");
    expect(calls.at(-1)?.path).toBe("/process.Process/SendSignal");
  });
  it("splits large input, orders writes, then closes stdin", async () => {
    const { request, calls, stream } = envd();
    const bytes = Buffer.alloc(1024 * 1024 + 1, 255);
    bytes[bytes.length - 1] = 13;
    const pending = e2bExec(request, ["cat"], {
      stdin: new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(bytes.subarray(0, 5));
          controller.enqueue(bytes.subarray(5, 27));
          controller.enqueue(bytes.subarray(27));
          controller.close();
        },
      }),
    });
    await stream.write(start);
    const proc = await pending;
    expect(proc.stdin).toBeNull();
    const result = await proc.output();
    expect(Buffer.from(result.stdout).equals(bytes)).toBe(true);
    expect(calls[1]?.body).toEqual({ count: 2 });
    expect(calls.map(({ path }) => path)).toEqual([
      "/process.Process/Start",
      "/process.Process/StreamInput",
      "/process.Process/CloseStdin",
    ]);
  });
  it("sends the next block of a large archive only after envd accepts the last", async () => {
    const { request, stream } = envd();
    const bytes = Buffer.alloc(1024 * 1024);
    const values: Array<number> = [];
    let sent = 0;
    const stdin = new ReadableStream<Uint8Array>({
      pull(controller) {
        const block = Buffer.from(bytes);
        block[block.length - 1] = ++sent;
        controller.enqueue(block);
        if (sent === 65) {
          controller.close();
        }
      },
    });
    let uploads = 0;
    let active = false;
    const pending = e2bExec(
      async (path, init) => {
        expect(active).toBe(false);
        if (!path.endsWith("/StreamInput")) {
          return request(path, init);
        }
        active = true;
        uploads++;
        const body = new Response(init.body).body;
        if (!body) {
          throw new Error("No uploaded bytes");
        }
        let first = true;
        for await (const chunk of body) {
          if (!ArrayBuffer.isView(chunk)) {
            throw new Error("Expected bytes on the upload stream");
          }
          const part = Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength);
          if (first) {
            expect(part).toEqual(Buffer.of(0, 0, 0, 0, 6, 10, 4, 10, 2, 8, 42));
            first = false;
          } else {
            expect(part.length).toBe(bytes.length + 17);
            values.push(part.at(-1) ?? -1);
          }
        }
        active = false;
        return new Response(Buffer.concat([frame(""), trailer]));
      },
      ["cat"],
      { stdin },
    );
    await stream.write(start);
    expect((await (await pending).output()).exitCode).toBe(0);
    expect(uploads).toBe(2);
    expect(values).toEqual(Array.from({ length: 65 }, (_, i) => i + 1));
  });
  it("propagates a Connect error instead of closing a partial upload", async () => {
    const { request, stream, calls } = envd();
    const pending = e2bExec(
      async (path, init) =>
        path.endsWith("/StreamInput")
          ? new Response(frame('{"error":{"code":"unavailable","message":"lost stdin"}}', 2))
          : request(path, init),
      ["cat"],
      { stdin: new Blob(["input"]).stream() },
    );
    await stream.write(start);
    const proc = await pending;
    await expect(proc.output()).rejects.toThrow("E2B StreamInput: unavailable: lost stdin");
    expect(calls.map((call) => call.path)).toEqual([
      "/process.Process/Start",
      "/process.Process/SendSignal",
    ]);
  });
  it("kills once even if aborted before the pid arrives", async () => {
    const { request, calls, stream } = envd();
    const controller = new AbortController();
    const pending = e2bExec(request, ["sleep", "60"], { signal: controller.signal });
    controller.abort();
    await stream.write(start);
    const proc = await pending;
    proc.kill();
    expect(await proc.exitCode).toBe(-1);
    expect(calls.slice(1)).toEqual([
      { path: "/process.Process/SendSignal", body: { process: { pid: 42 }, signal: 9 } },
    ]);
  });
  it("reports HTTP and Connect failures before startup", async () => {
    await expect(
      e2bExec(async () => new Response("denied", { status: 403 }), ["cat"]),
    ).rejects.toThrow("E2B Start (403): denied");
    await expect(
      e2bExec(
        async () =>
          new Response(frame('{"error":{"code":"not_found","message":"no executable"}}', 2)),
        ["cat"],
      ),
    ).rejects.toThrow("not_found: no executable");
  });
  it("rejects incomplete output instead of treating it as a successful command", async () => {
    const proc = await e2bExec(
      async () => new Response(Buffer.concat([start, exit, trailer.subarray(0, 3)])),
      ["cat"],
    );
    await expect(proc.output()).rejects.toThrow("Truncated");
  });
});
