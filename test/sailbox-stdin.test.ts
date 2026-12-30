import { it, expect } from "vite-plus/test";
import { sailboxInput } from "../src/sailbox-stdin";
import { sailboxInputSocket } from "../src/sailbox-api";

class Socket extends EventTarget<WebSocketEventMap> {
  packets: Array<Buffer> = [];
  accepted = false;
  closed = false;
  accept() {
    this.accepted = true;
  }
  send(packet: Uint8Array) {
    this.packets.push(Buffer.from(packet));
  }
  ack(offset: number) {
    this.dispatchEvent(
      new MessageEvent("message", { data: JSON.stringify({ accepted_through: offset }) }),
    );
  }
  close() {
    this.closed = true;
  }
}
const tick = () =>
  new Promise<void>((resolve) => {
    setImmediate(resolve);
  });

it("pipelines sixteen binary writes per window and waits for complete acknowledgement", async () => {
  const socket = new Socket();
  const stream = sailboxInput(async () => socket, "123");
  const bytes = Buffer.alloc(1024 * 1024 + 13, 251);
  const sent = stream.write(bytes, 52);
  await tick();
  expect(socket.accepted).toBe(true);
  expect(socket.packets).toHaveLength(16);
  for (const [i, packet] of socket.packets.entries()) {
    expect(packet.length).toBe(65_536 + 9);
    expect(packet.readBigUInt64BE()).toBe(BigInt(i * 65_536 + 52));
    expect(packet[8]).toBe(0);
    socket.ack(52 + i * 65_536 + 100);
    await tick();
    expect(socket.packets).toHaveLength(16);
    socket.ack(52 + (i + 1) * 65_536);
  }
  await tick();
  expect(socket.packets).toHaveLength(17);
  socket.ack(52 + bytes.length);
  expect(await sent).toBe(52 + bytes.length);
  expect(Buffer.concat(socket.packets.map((p) => p.subarray(9))).equals(bytes)).toBe(true);
  stream.close();
  expect(socket.closed).toBe(true);
});

it("returns the offset for PUT replay on disconnect and reopens for the next batch", async () => {
  const first = new Socket();
  const next = new Socket();
  const sockets = [first, next];
  const stream = sailboxInput(async () => sockets.shift(), "123");
  const write = stream.write(Buffer.alloc(100_000), 0);
  await tick();
  first.ack(761);
  first.dispatchEvent(new Event("close"));
  expect(await write).toBe(761);
  const resumed = stream.write(Buffer.of(1), 100_000);
  await tick();
  expect(next.packets[0]?.readBigUInt64BE()).toBe(100_000n);
  next.ack(100_001);
  expect(await resumed).toBe(100_001);
  stream.close();
});

it("checks VM ownership and declines upgrades without the v2 window", async () => {
  const socket = new Socket();
  const control = { sailboxAccess: async () => "sb_a", sailboxKey: async () => "key" };
  const calls: Array<Request> = [];
  const send: typeof fetch = async (url, init) => {
    calls.push(new Request(url, init));
    return Object.assign(new Response(), { webSocket: socket });
  };
  expect(await sailboxInputSocket("agent", "sb_b", "123", control, send)).toBeUndefined();
  expect(await sailboxInputSocket("agent", "sb_a", "../", control, send)).toBeUndefined();
  expect(calls).toHaveLength(0);
  expect(await sailboxInputSocket("agent", "sb_a", "123", control, send)).toBeUndefined();
  expect(calls[0]?.url).toBe(
    "https://sailbox-api.sailresearch.com/v1/sailboxes/sb_a/exec/123/stdin/stream",
  );
  expect(calls[0]?.headers.get("authorization")).toBe("Bearer key");
  expect(calls[0]?.headers.get("sec-websocket-protocol")).toBe("sail.stdin.v2");
  expect(calls[0]?.redirect).toBe("manual");
  expect(socket.closed).toBe(true);
});
