import { expect } from "vite-plus/test";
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

export { frame, start, exit, trailer, envd };
