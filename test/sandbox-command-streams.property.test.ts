import type { JsonObject } from "@earendil-works/pi-durable";
import { envd, start, frame as connectFrame } from "./e2b-envd.ts";
import { expect, it } from "vite-plus/test";
import { e2bExec } from "../src/e2b-process.ts";
import { sailboxExec } from "../src/sailbox-process.ts";
import { parseJsonObject } from "../src/parse.ts";
import { fc } from "./property.ts";

const event = fc.record({
  channel: fc.constantFrom("stdout", "stderr", "ping"),
  bytes: fc.uint8Array({ maxLength: 128 }),
});
const transcript = fc.array(event, { maxLength: 20 });
const cuts = fc.array(fc.integer({ min: 1, max: 100 }), { minLength: 1 });
function fragmented(wire: Buffer, widths: Array<number>, missing: number) {
  const data = wire.subarray(0, Math.max(0, wire.length - missing));
  let i = 0;
  let at = 0;
  return new Response(
    new ReadableStream<Uint8Array>({
      pull(c) {
        if (at === data.length) {
          c.close();
          return;
        }
        const chunk = data.subarray(at, at + (widths[i++ % widths.length] ?? 1));
        c.enqueue(chunk);
        at += chunk.length;
      },
    }),
  );
}
const frame = (object: JsonObject, flags = 0) => connectFrame(JSON.stringify(object), flags);

it("E2B and Sailbox agree on every byte and status regardless of frame boundaries, and reject truncated replies", async () => {
  await fc.assert(
    fc.asyncProperty(
      transcript,
      cuts,
      fc.constantFrom(-1, 0, 1, 42, 137, 255),
      fc.boolean(),
      fc.nat(250),
      async (events, widths, status, ignore, cut) => {
        const seq = { stdout: 0, stderr: 0 };
        const bytes = { stdout: Array<Uint8Array>(), stderr: Array<Uint8Array>() };
        const json: Array<JsonObject> = [];
        const frames = [frame({ event: { start: { pid: 1 } } })];
        for (const { channel, bytes: data } of events) {
          if (channel === "ping") {
            json.push({ type: "heartbeat", note: "🙂" });
            frames.push(frame({ event: { keepalive: {} } }));
            continue;
          }
          bytes[channel].push(data);
          const encoded = Buffer.from(data).toString("base64");
          json.push({ type: channel, seq: ++seq[channel], data: encoded });
          frames.push(frame({ event: { data: { [channel]: encoded } } }));
        }
        const stdout = Buffer.concat(bytes.stdout);
        const stderr = Buffer.concat(bytes.stderr);
        json.push({
          type: "exit",
          return_code: status,
          stdout_total_bytes: stdout.length,
          stderr_total_bytes: stderr.length,
        });
        frames.push(
          frame({ event: { end: status ? { exitCode: status, error: "失败" } : {} } }),
          frame({}, 2),
        );
        for (const [exec, start] of [
          [e2bExec, "/process.Process/Start"],
          [sailboxExec, "/exec"],
        ] as const) {
          for (const missing of [0, cut + 1]) {
            const result = exec(
              async (path, init) => {
                if (path !== start) {
                  return Response.json({});
                }
                if (start !== "/exec") {
                  return fragmented(Buffer.concat(frames), widths, missing);
                }
                const id = parseJsonObject(String(init.body)).idempotency_key;
                const wire = Buffer.from(
                  [{ type: "started", exec_request_id: id }, ...json]
                    .map((x) => JSON.stringify(x))
                    .join("\r\n\n"),
                );
                return fragmented(wire, widths, missing);
              },
              ["cat"],
              ignore ? { stderr: "ignore" } : {},
            ).then((proc) => proc.output());
            if (missing) {
              await expect(result).rejects.toThrow();
              continue;
            }
            const output = await result;
            expect(output.exitCode).toBe(status);
            expect(Buffer.from(output.stdout).equals(stdout)).toBe(true);
            expect(Buffer.from(output.stderr).equals(ignore ? Buffer.alloc(0) : stderr)).toBe(true);
          }
        }
      },
    ),
  );
});

const input = fc.array(
  fc.record({
    seed: fc.uint8Array({ minLength: 1, maxLength: 32 }),
    length: fc.oneof(
      fc.nat(1024),
      fc.constantFrom(0, 127, 128, 16_384, 65_535, 65_536, 65_537, 262_145, 1_048_577),
    ),
  }),
  { maxLength: 6 },
);
const expand = ({ seed, length }: { seed: Uint8Array; length: number }) =>
  Buffer.alloc(length, seed);

it("E2B delivers the same ordered input through interactive writes, binary bursts and file streams", async () => {
  await fc.assert(
    fc.asyncProperty(input, fc.constantFrom("stream", "proxy", "pipe"), async (spec, mode) => {
      const chunks = spec.map(expand);
      const { request, stream, calls } = envd();
      const stdin =
        mode === "stream"
          ? new ReadableStream<Uint8Array>({
              start(c) {
                for (const chunk of chunks) {
                  c.enqueue(chunk);
                }
                c.close();
              },
            })
          : "pipe";
      const opening = e2bExec(request, ["cat"], { stdin, proxyInput: mode === "proxy" });
      await stream.write(start);
      const proc = await opening;
      const writer = proc.stdin?.getWriter();
      const feed = async () => {
        if (writer) {
          for (const chunk of chunks) {
            await writer.write(chunk);
          }
          await writer.close();
        }
      };
      const [result] = await Promise.all([proc.output(), feed()]);
      expect(Buffer.from(result.stdout).equals(Buffer.concat(chunks))).toBe(true);
      expect(calls.filter((call) => call.path.endsWith("/CloseStdin"))).toHaveLength(1);
    }),
  );
});

it("Sailbox stdin replays just the missing suffix on partial acknowledgements and disconnects", async () => {
  await fc.assert(
    fc.asyncProperty(
      input,
      fc.array(fc.record({ dropAt: fc.nat(6), accepted: fc.nat(65_536), lost: fc.nat(1_048_576) })),
      fc.integer({ min: 16_384, max: 262_144 }),
      async (spec, losses, putLimit) => {
        const chunks = spec.map(expand);
        const expected = Buffer.concat(chunks);
        const received = Buffer.alloc(expected.length);
        let through = 0;
        let acknowledged = 0;
        let eof = 0;
        let attempt = 0;
        let valid = true;
        const { readable, writable } = new TransformStream<Uint8Array, Uint8Array>();
        const wire = writable.getWriter();
        const emit = (event: JsonObject) => wire.write(Buffer.from(JSON.stringify(event) + "\n"));
        class Socket extends EventTarget<WebSocketEventMap> {
          loss = losses[attempt++];
          packets = 0;
          lastSent = 0;
          accept() {}
          close() {}
          send(data: Uint8Array) {
            const packet = Buffer.from(data);
            const offset = Number(packet.readBigUInt64BE());
            const body = packet.subarray(9);
            this.lastSent = offset + body.length;
            const dropped = this.loss?.dropAt === this.packets++;
            queueMicrotask(() => {
              if (this.closed) {
                return;
              }
              valid &&= offset === through && packet[8] === 0 && body.length <= 65_536;
              const count = dropped ? Math.min(this.loss?.accepted ?? 0, body.length) : body.length;
              body.copy(received, offset, 0, count);
              through += count;
              if (!dropped && through < this.lastSent) {
                return;
              }
              const ack =
                through - (dropped ? Math.min(through - acknowledged, this.loss?.lost ?? 0) : 0);
              acknowledged = ack;
              this.dispatchEvent(
                new MessageEvent("message", { data: JSON.stringify({ accepted_through: ack }) }),
              );
              if (dropped) {
                this.closed = true;
                this.dispatchEvent(new Event("close"));
              }
            });
          }
          closed = false;
        }
        const proc = await sailboxExec(
          async (path, init) => {
            if (path === "/exec") {
              void emit({
                type: "started",
                exec_request_id: parseJsonObject(String(init.body)).idempotency_key ?? null,
              });
              return new Response(readable);
            }
            const params = new URL(path, "https://example.org").searchParams;
            const offset = Number(params.get("offset"));
            const data = Buffer.from(await new Response(init.body).arrayBuffer());
            expect(offset).toBe(acknowledged);
            expect(data.equals(expected.subarray(offset, offset + data.length))).toBe(true);
            if (params.get("eof") === "true") {
              eof++;
              expect(data.length).toBe(0);
              expect(offset).toBe(expected.length);
              await emit({ type: "exit", return_code: 0 });
            } else {
              const end = Math.min(data.length, putLimit);
              data.copy(received, offset, 0, end);
              through = Math.max(through, offset + end);
            }
            acknowledged = through;
            return Response.json({ accepted_through: through });
          },
          ["cat"],
          { stdin: "pipe" },
          async () => new Socket(),
        );
        const writer = proc.stdin?.getWriter();
        for (const chunk of chunks) {
          await writer?.write(chunk);
        }
        await writer?.close();
        expect(await proc.exitCode).toBe(0);
        expect(eof).toBe(1);
        expect(valid).toBe(true);
        expect(received.equals(expected)).toBe(true);
      },
    ),
  );
});

it("rejects acknowledgements for stdin bytes that neither transport has sent", async () => {
  await fc.assert(
    fc.asyncProperty(fc.integer({ min: 1, max: 65_536 }), fc.boolean(), async (extra, upgraded) => {
      const bytes = Buffer.alloc((upgraded ? 1_048_576 : 262_144) + extra);
      const { readable, writable } = new TransformStream<Uint8Array, Uint8Array>();
      const wire = writable.getWriter();
      const emit = (event: JsonObject) => wire.write(Buffer.from(JSON.stringify(event) + "\n"));
      class Dropped extends EventTarget<WebSocketEventMap> {
        accept() {}
        close() {}
        send() {
          queueMicrotask(() => this.dispatchEvent(new Event("close")));
        }
      }
      const proc = await sailboxExec(
        async (path, init) => {
          if (path === "/exec") {
            void emit({
              type: "started",
              exec_request_id: parseJsonObject(String(init.body)).idempotency_key ?? null,
            });
            return new Response(readable);
          }
          if (path.endsWith("/cancel")) {
            await wire.close();
            return Response.json({});
          }
          if (path.endsWith("eof=true")) {
            await emit({ type: "exit", return_code: 0 });
          }
          return Response.json({ accepted_through: bytes.length });
        },
        ["cat"],
        { stdin: "pipe" },
        async () => (upgraded ? new Dropped() : undefined),
      );
      const writer = proc.stdin?.getWriter();
      const send = async () => {
        await writer?.write(bytes);
        await writer?.close();
      };
      await expect(send()).rejects.toThrow("acknowledgement");
      await expect(proc.exitCode).rejects.toThrow("acknowledgement");
    }),
  );
});
