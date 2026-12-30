import { afterEach, expect, it, vi } from "vite-plus/test";
import { joinSockets } from "../src/join-sockets";
import { Speech } from "../src/speech";

vi.mock("cloudflare:workers", () => ({
  DurableObject: class {
    constructor(
      readonly ctx: unknown,
      readonly env: unknown,
    ) {}
  },
}));

function fake<T>(parts: unknown): T {
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- partial stand-ins for Workers platform objects.
  return parts as T;
}

class Socket extends EventTarget {
  binaryType = "blob";
  readyState: number = WebSocket.OPEN;
  accept = vi.fn();
  send = vi.fn();
  close = vi.fn(() => {
    this.readyState = WebSocket.CLOSING;
  });

  receive(data: string | ArrayBuffer) {
    this.dispatchEvent(new MessageEvent("message", { data }));
  }

  leave(code: number) {
    this.readyState = WebSocket.CLOSED;
    this.dispatchEvent(new CloseEvent("close", { code, reason: "bye" }));
  }
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it.each([5000, 15 * 60_000])(
  "filters the client's speech but not replies, respects the %i ms idle time and ends the room on a code-zero close",
  async (idleMs) => {
    const client = new Socket();
    const upstream = new Socket();
    vi.stubGlobal(
      "WebSocketPair",
      class {
        0 = {};
        1 = client;
      },
    );
    // Node's Response rejects status 101.
    vi.stubGlobal(
      "Response",
      class {
        constructor(_body: unknown, init: ResponseInit) {
          Object.assign(this, init);
        }
      },
    );
    const waitUntil = vi.fn<(done: Promise<void>) => void>();
    const setInactivityTimeout = vi.fn(async () => {});
    const speech = new Speech(
      fake({
        waitUntil,
        storage: { kv: { get: () => "token" } },
        blockConcurrencyWhile: (run: () => Promise<void>) => run(),
        container: {
          running: true,
          setInactivityTimeout,
          getTcpPort: () => ({ fetch: async () => ({ webSocket: upstream }) }),
        },
      }),
      fake({ SPEECH_IDLE_MS: idleMs }),
    );
    const response = await speech.fetch(
      new Request("https://speech.internal/room", {
        headers: { upgrade: "websocket", "x-room": "p2-test", "x-participant-id": "owner" },
      }),
    );
    expect(response.status).toBe(101);
    for (const socket of [client, upstream]) {
      expect(socket.accept).toHaveBeenCalledOnce();
      expect(socket.binaryType).toBe("arraybuffer");
    }
    expect(setInactivityTimeout).toHaveBeenCalledWith(idleMs);
    setInactivityTimeout.mockClear();
    vi.spyOn(Date, "now").mockReturnValue(Date.now() + 60_000);
    const audio = new ArrayBuffer(64 * 1024);
    const large = new ArrayBuffer(audio.byteLength + 1);
    upstream.receive('{"type":"welcome"}');
    upstream.receive(large);
    expect(client.send.mock.calls).toEqual([['{"type":"welcome"}'], [large]]);
    expect(setInactivityTimeout).not.toHaveBeenCalled();
    client.receive(' { "type": "reset" } ');
    client.receive('{"type":"admin_exec"}');
    client.receive(audio);
    client.receive(large);
    expect(upstream.send.mock.calls).toEqual([['{"type":"reset"}'], [audio]]);
    expect(setInactivityTimeout).toHaveBeenCalledExactlyOnceWith(idleMs);
    client.leave(0);
    expect(upstream.close).toHaveBeenCalledExactlyOnceWith(1011, "bye");
    await expect(waitUntil.mock.calls[0]?.[0]).resolves.toBeUndefined();
  },
);

it.each([1000, 1004, 1005, 1006, 1015, 4000])(
  "relays ordinary frames and handles an upstream close with code %i",
  async (code) => {
    const client = new Socket();
    const upstream = new Socket();
    const joined = joinSockets(fake(client), fake(upstream));
    client.receive("plain text");
    expect(upstream.send).toHaveBeenCalledExactlyOnceWith("plain text");
    upstream.leave(code);
    client.dispatchEvent(new Event("error"));
    expect(client.close).toHaveBeenCalledExactlyOnceWith(
      code === 1000 || code === 4000 ? code : 1011,
      "bye",
    );
    expect(upstream.close).not.toHaveBeenCalled();
    await joined;
  },
);

it.each(["accept", "send", "error"])(
  "retires both peers on %s failure even if one close throws",
  async (failure) => {
    const client = new Socket();
    const upstream = new Socket();
    const fail = () => {
      throw new Error(`${failure} failure`);
    };
    const reported = vi.fn();
    vi.stubGlobal("reportError", reported);
    client.close.mockImplementation(fail);
    if (failure === "accept" || failure === "send") {
      upstream[failure].mockImplementation(fail);
    }
    const joined = joinSockets(fake(client), fake(upstream));
    if (failure === "send") {
      client.receive("first");
    } else if (failure === "error") {
      upstream.dispatchEvent(new Event("error"));
    }
    upstream.receive("late");
    upstream.leave(1000);
    expect(client.send).not.toHaveBeenCalled();
    expect(reported).toHaveBeenCalledWith(new Error(`${failure} failure`));
    for (const socket of [client, upstream]) {
      expect(socket.close).toHaveBeenCalledExactlyOnceWith(1011, "the connection was lost");
    }
    await joined;
  },
);
