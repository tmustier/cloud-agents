import { execFile, spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { once } from "node:events";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { connect, createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Writable } from "node:stream";
import { promisify } from "node:util";
import { afterEach, beforeEach, expect, it } from "vite-plus/test";
import { KEEP_OUTPUT } from "../src/guest-network.ts";
import proxySource from "../src/guest-proxy.py?raw";
import { guestTunnel, refilled } from "../src/guest-tunnel.ts";

let root: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "refill-"));
});
afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

async function freePort(): Promise<number> {
  const server = createServer().listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  server.close();
  await once(server, "close");
  if (address === null || typeof address === "string") {
    throw new Error("No port");
  }
  return address.port;
}

const LEFT = 1024 * 1024;

/** The guest's proxy with its relay, over a wire that for `ms` after each `every` bytes keeps only the last 1 MiB. */
async function network(
  every: number,
  ms: number,
  wait: number,
  respond: (hash: Promise<string>) => Promise<Response> = async (hash) => new Response(await hash),
) {
  const port = await freePort();
  const source = proxySource
    .replace("/etc/cloudflare/certs/cloudflare-containers-ca.crt", join(root, "ca.crt"))
    .replace("/var/lib/guest-proxy", join(root, "private"))
    .replace("proxy, 18443", `proxy, ${port}`)
    .replace("WAIT_SECONDS = 60", `WAIT_SECONDS = ${wait}`)
    .replace("browser=True), 18444", `browser=True), ${await freePort()}`);
  const guest = spawn("python3", ["-I", "-c", source, KEEP_OUTPUT]);
  let passed = 0;
  let held: Array<Buffer> | undefined;
  let isCut = false;
  const wire = new ReadableStream<Uint8Array>({
    start(controller) {
      guest.stdout.on("data", (chunk: Buffer) => {
        if (held) {
          held.push(chunk);
          while (held.reduce((sum, { length }) => sum + length, 0) > LEFT) {
            held.shift();
            isCut = true;
          }
          return;
        }
        controller.enqueue(chunk);
        passed += chunk.length;
        if (passed >= every) {
          passed = 0;
          held = [];
          setTimeout(() => {
            if (isCut) {
              controller.enqueue(new Uint8Array());
            }
            held?.forEach((bytes) => controller.enqueue(bytes));
            held = undefined;
            isCut = false;
          }, ms);
        }
      });
      guest.stdout.on("end", () => controller.close());
    },
  });
  const lost: Array<number> = [];
  const tunnel = guestTunnel(
    wire,
    Writable.toWeb(guest.stdin),
    (request) => {
      const hashed = async () => {
        const hash = createHash("sha256");
        for await (const chunk of request.body ?? []) {
          hash.update(chunk);
        }
        return hash.digest("hex");
      };
      return respond(hashed());
    },
    undefined,
    undefined,
    (received) => lost.push(received),
  );
  const closed = tunnel.closed.catch(() => {});
  await tunnel.ready;
  return {
    lost,
    port,
    upload: async (file: string) => {
      const { stdout } = await promisify(execFile)("curl", [
        "-sS",
        "--max-time",
        "60",
        "--proxy",
        `http://127.0.0.1:${port}`,
        "--data-binary",
        `@${file}`,
        "http://sink.test/",
      ]);
      return stdout;
    },
    async close() {
      guest.kill();
      await closed;
    },
  };
}

it("gets uploads through whole and in order when the provider keeps losing output", async () => {
  const files = Array.from({ length: 3 }, (_, index) => {
    const bytes = randomBytes(90_000_000);
    const path = join(root, String(index));
    writeFileSync(path, bytes);
    return { path, sha: createHash("sha256").update(bytes).digest("hex") };
  });
  const io = await network(50_000_000, 700, 10);
  const replies = await Promise.all(files.map(({ path }) => io.upload(path)));
  expect(replies).toEqual(files.map(({ sha }) => sha));
  expect(io.lost.length).toBeGreaterThan(2);
  await io.close();
});

it("takes all of an upload from a client that reads nothing of a long reply until it is sent", async () => {
  const body = randomBytes(100_000_000);
  const hashed = Promise.withResolvers<string>();
  const io = await network(Infinity, 0, 0.5, async (hash) => {
    void hash.then(hashed.resolve, hashed.reject);
    let left = 60;
    return new Response(
      new ReadableStream({
        async pull(controller) {
          if (left-- === 0) {
            await hashed.promise;
            controller.close();
          } else {
            controller.enqueue(new Uint8Array(1_000_000));
          }
        },
      }),
    );
  });
  const client = connect(io.port, "127.0.0.1").pause();
  client.write(
    `POST http://sink.test/ HTTP/1.1\r\nHost: sink.test\r\nContent-Length: ${body.length}\r\n\r\n`,
  );
  await new Promise((resolve) => {
    client.write(body, resolve);
  });
  let replied = 0;
  client.on("data", (chunk) => {
    replied += chunk.length;
  });
  client.resume();
  await once(client, "close");
  expect(await hashed.promise).toBe(createHash("sha256").update(body).digest("hex"));
  expect(replied).toBeGreaterThan(60_000_000);
  await io.close();
});

it("asks again when the output sent again is lost too, also with its mark split or cut", async () => {
  const asked: Array<Buffer> = [];
  const acknowledged: Array<bigint> = [];
  const wire = new TransformStream<Uint8Array, Uint8Array>(undefined, undefined, {
    highWaterMark: 100,
  });
  const guest = wire.writable.getWriter();
  const reader = refilled(
    wire.readable.getReader(),
    (type, payload) => {
      if (type === "R") {
        asked.push(payload);
      } else {
        acknowledged.push(payload.readBigUInt64BE());
      }
    },
    () => {},
  );
  const next = async () => Buffer.from((await reader.read()).value ?? []).toString();
  await guest.write(Buffer.from("abc"));
  expect(await next()).toBe("abc");
  await guest.write(Buffer.alloc(0));
  const reading = next();
  await expect.poll(() => asked.length).toBe(1);
  const [first] = asked;
  expect(first?.readBigUInt64BE()).toBe(3n);
  await guest.write(Buffer.concat([Buffer.from("ghi"), first?.subarray(8, 20) ?? Buffer.of()]));
  await guest.write(Buffer.alloc(0));
  await expect.poll(() => asked.length).toBe(2);
  const mark = asked[1]?.subarray(8) ?? Buffer.of();
  expect(asked[1]?.readBigUInt64BE()).toBe(3n);
  await guest.write(Buffer.concat([Buffer.from("jkl"), mark.subarray(0, 5)]));
  await guest.write(mark.subarray(5, 6));
  await guest.write(mark.subarray(6));
  await guest.write(Buffer.from("defghijkl"));
  expect(await reading).toBe("defghijkl");
  await guest.write(Buffer.alloc(5_000_000));
  await next();
  expect(acknowledged).toEqual([5_000_012n]);
  await guest.write(Buffer.alloc(0));
  void guest.close();
  await expect(reader.read()).rejects.toThrow("lost after 5000012 bytes");
});
