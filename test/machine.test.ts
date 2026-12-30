import { describe, expect, it } from "vitest";
import {
  isDaemonToken,
  isDesktopBookkeeping,
  isDaemonBookkeeping,
  relayDaemon,
} from "../src/machine";

function setUp(output: ReadableStream<Uint8Array>) {
  const written: Array<string> = [];
  const sent: Array<number> = [];
  const closed: Array<[number | undefined, string | undefined]> = [];
  let killed = false;
  const daemon = {
    stdin: new WritableStream<Uint8Array>({
      write: (bytes) => {
        written.push(new TextDecoder().decode(bytes));
      },
    }),
    stdout: output,
    kill: () => {
      killed = true;
    },
  };
  const socket = {
    send: (data: string | ArrayBuffer | ArrayBufferView) => {
      sent.push(typeof data === "string" ? data.length : data.byteLength);
    },
    close: (code?: number, reason?: string) => {
      closed.push([code, reason]);
    },
  };
  return { daemon, socket, written, sent, closed, killed: () => killed };
}

const settle = () =>
  new Promise((resolve) => {
    setTimeout(resolve, 10);
  });
const MB = 1024 * 1024;

describe("relayDaemon", () => {
  it("keeps what arrives before the sandbox woke, and stops the daemon when its client leaves", async () => {
    const { daemon, socket, written, closed, killed } = setUp(new ReadableStream());
    let wake: (() => void) | undefined;
    const relay = relayDaemon(socket, async () => {
      await new Promise<void>((resolve) => {
        wake = resolve;
      });
      return daemon;
    });
    relay.receive(new TextEncoder().encode("one").buffer);
    wake?.();
    await settle();
    relay.receive(new TextEncoder().encode("two").buffer);
    await settle();
    expect(written).toEqual(["one", "two"]);
    relay.leave();
    expect(killed()).toBe(true);
    expect(closed).toEqual([]);
  });

  it("reads no further ahead than its client keeps up", async () => {
    let made = 0;
    const output = new ReadableStream<Uint8Array>({
      pull: (controller) => {
        made++;
        controller.enqueue(new Uint8Array(MB));
      },
    });
    const { daemon, socket, sent } = setUp(output);
    const relay = relayDaemon(socket, async () => daemon);
    await settle();
    const ahead = sent.length;
    expect(ahead).toBe(5);
    expect(made).toBeLessThan(8);
    relay.receive(String(3 * MB));
    await settle();
    expect(sent.length).toBe(ahead + 3);
    relay.leave();
    await relay.ended;
  });

  it("says why the sandbox could not start", async () => {
    const { socket, closed } = setUp(new ReadableStream());
    await relayDaemon(socket, () => Promise.reject(new Error("é".repeat(100)))).ended;
    expect(closed[0]?.[0]).toBe(4002);
    expect(new TextEncoder().encode(closed[0]?.[1]).byteLength).toBeLessThanOrEqual(123);
  });
});

it("takes only pi-env's own tokens, as one ends up in a shell command", () => {
  expect(isDaemonToken("0123456789abcdef0123456789abcdef")).toBe(true);
  expect(isDaemonToken("0123456789abcdef0123456789abcde;")).toBe(false);
  expect(isDaemonToken("0123456789abcdef0123456789abcdef\n")).toBe(false);
});

function frame(type: number, body: string): Uint8Array {
  const json = new TextEncoder().encode(body);
  const bytes = new Uint8Array(13 + json.length);
  const view = new DataView(bytes.buffer);
  view.setUint32(0, 9 + json.length);
  view.setUint8(4, type);
  view.setUint32(5, 0);
  view.setUint32(9, json.length);
  bytes.set(json, 13);
  return bytes;
}

function joined(...frames: Array<Uint8Array>): ArrayBuffer {
  const all = new Uint8Array(frames.reduce((sum, one) => sum + one.length, 0));
  let at = 0;
  for (const one of frames) {
    all.set(one, at);
    at += one.length;
  }
  return all.buffer;
}

describe("a client's keepalive", () => {
  it("is told apart from requests, which are work", () => {
    const ping = frame(6, "{}");
    expect(isDaemonBookkeeping(joined(ping))).toBe(true);
    expect(isDaemonBookkeeping(joined(ping, ping))).toBe(true);
    for (const op of ["ptyList", "ptyForeground", "ptyResize"]) {
      const lookup = frame(1, JSON.stringify({ op }));
      expect(isDaemonBookkeeping(joined(ping, lookup))).toBe(true);
      expect(isDaemonBookkeeping(joined(lookup, frame(1, '{"op":"ptyWrite"}')))).toBe(false);
    }
    expect(isDaemonBookkeeping(joined(frame(1, '{"op":"exec"}')))).toBe(false);
    expect(isDaemonBookkeeping(joined(ping, frame(1, "{}")))).toBe(false);
    expect(isDaemonBookkeeping(joined(ping.subarray(0, 8)))).toBe(false);
    expect(isDaemonBookkeeping(new ArrayBuffer(0))).toBe(false);
  });
});

describe("a desktop viewer's messages", () => {
  it("count as use only when someone types, points or copies", () => {
    expect(isDesktopBookkeeping(JSON.stringify({ type: "ping", id: 3 }))).toBe(true);
    expect(isDesktopBookkeeping(JSON.stringify({ type: "feedback", queue: 0, fps: 30 }))).toBe(
      true,
    );
    expect(isDesktopBookkeeping(JSON.stringify({ type: "display-presented", generation: 2 }))).toBe(
      true,
    );
    expect(
      isDesktopBookkeeping(JSON.stringify({ type: "text", action: "preedit", text: "a" })),
    ).toBe(false);
    expect(isDesktopBookkeeping(JSON.stringify({ type: "clipboard-write", text: "a" }))).toBe(
      false,
    );
    expect(isDesktopBookkeeping("acquire")).toBe(true);
    expect(isDesktopBookkeeping("release")).toBe(true);
    expect(isDesktopBookkeeping("{not json")).toBe(false);
    const record = new Uint8Array(16);
    for (const type of [1, 2, 3, 4, 5, 6, 8]) {
      record[1] = type;
      expect(isDesktopBookkeeping(record.buffer)).toBe(type === 5 || type === 6);
    }
    expect(isDesktopBookkeeping(new ArrayBuffer(4))).toBe(false);
  });
});
