import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import { Runner } from "../src/runner.ts";
import { encodeRunnerDataFrame, parseRunnerControlMessage } from "../src/runner-protocol.ts";

const presence = vi.hoisted(() =>
  vi.fn(async (_owner: string, _id: string, _update: { online: boolean }) => {}),
);
vi.mock("cloudflare:workers", () => ({
  DurableObject: class {
    constructor(
      readonly ctx: unknown,
      readonly env: unknown,
    ) {}
  },
  exports: { Control: { getByName: () => ({ updateRunnerPresence: presence }) } },
}));

function fake<T>(parts: unknown): T {
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- partial stand-ins for Workers platform objects.
  return parts as T;
}

class Socket {
  readyState: number = WebSocket.OPEN;
  sent: Array<unknown> = [];
  reason?: string;
  #attachment?: unknown;

  serializeAttachment(value: unknown) {
    this.#attachment = structuredClone(value);
  }

  deserializeAttachment() {
    return structuredClone(this.#attachment);
  }

  send(message: string | Uint8Array) {
    this.sent.push(
      typeof message === "string" ? (parseRunnerControlMessage(message) ?? message) : message,
    );
  }

  close(_code: number, reason: string) {
    if (new TextEncoder().encode(reason).byteLength > 123) {
      throw new SyntaxError("WebSocket close reason exceeds 123 UTF-8 bytes");
    }
    if (this.readyState === WebSocket.OPEN) {
      this.readyState = WebSocket.CLOSING;
      this.reason = reason;
    }
  }

  message(runner: Runner, message: string | ArrayBuffer) {
    return runner.webSocketMessage(fake(this), message);
  }

  async end(runner: Runner, event: "close" | "error", reason = "closed") {
    this.readyState = WebSocket.CLOSING;
    if (event === "close") {
      await runner.webSocketClose(fake(this), 1000, reason);
    } else {
      await runner.webSocketError(fake(this));
    }
    this.readyState = WebSocket.CLOSED;
  }
}

beforeEach(() => {
  presence.mockClear();
  vi.stubGlobal(
    "WebSocketPair",
    class {
      0 = {};
      1 = new Socket();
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
});
afterEach(() => vi.unstubAllGlobals());

function request(sessionId?: string) {
  const headers = new Headers({ upgrade: "websocket" });
  if (sessionId !== undefined) {
    headers.set("x-session-id", sessionId);
    headers.set("x-pi-env-token", "token");
  }
  return new Request(`https://runner.internal/${sessionId ? "session" : "connect"}`, { headers });
}

function bridge() {
  const kv = new Map<string, unknown>();
  const sockets = new Map<Socket, Array<string>>();
  const ctx = {
    id: { name: "ada:mac" },
    storage: {
      kv: {
        get: (key: string) => kv.get(key),
        put: (key: string, value: unknown) => kv.set(key, value),
      },
    },
    acceptWebSocket: (ws: Socket, tags: Array<string>) => sockets.set(ws, tags),
    getWebSockets: (tag?: string) =>
      [...sockets].flatMap(([ws, tags]) =>
        ws.readyState !== WebSocket.CLOSED && (!tag || tags.includes(tag)) ? [ws] : [],
      ),
  };
  const wake = () => new Runner(fake(ctx), fake({ OWNER: "ada" }));
  const runner = wake();
  async function upgrade(sessionId?: string) {
    expect((await runner.fetch(request(sessionId))).status).toBe(101);
    const server = [...sockets.keys()].at(-1);
    if (!server) {
      throw new Error("No socket accepted");
    }
    return server;
  }
  return { runner, upgrade, wake };
}

const hello = JSON.stringify({
  type: "hello",
  hostname: "mac",
  platform: "darwin",
  cwd: "/tmp",
  capabilities: ["network", "connect"],
});
const online = () => presence.mock.calls.map(([, , update]) => update.online);

it.each(["close", "error", "disconnect", "reconnect"] as const)(
  "ends both ready and waiting sessions on daemon %s",
  async (event) => {
    const { runner, upgrade } = bridge();
    expect((await runner.fetch(request("a"))).status).toBe(503);
    const daemon = await upgrade();
    await daemon.message(runner, hello);
    expect(runner.sharesNetwork(true)).toBe(true);
    const pending = runner.route(new Request("https://example.com/"));
    const a = await upgrade("a");
    const b = await upgrade("b");
    await a.message(runner, "ready");
    if (event === "reconnect") {
      await upgrade();
    } else if (event === "disconnect") {
      await runner.disconnect("runner revoked");
    } else {
      await daemon.end(runner, event, "é".repeat(61) + "!");
    }
    expect(daemon.readyState).not.toBe(WebSocket.OPEN);
    expect(a.readyState).toBe(WebSocket.CLOSING);
    expect(b.readyState).toBe(WebSocket.CLOSING);
    expect((await pending).status).toBe(502);
    expect(runner.sharesNetwork()).toBe(false);
    expect(runner.isOnline()).toBe(event === "reconnect");
    if (event === "disconnect") {
      await daemon.message(runner, hello);
      await daemon.end(runner, "close");
    }
    expect(online()).toEqual([true, true, event === "reconnect"]);
    if (event !== "reconnect") {
      expect((await runner.fetch(request("c"))).status).toBe(503);
    }
  },
);

it("does not admit sessions while a closing daemon remains in the hibernation registry", async () => {
  const { runner, upgrade } = bridge();
  const daemon = await upgrade();
  daemon.close(1000, "leaving");
  expect(runner.isOnline()).toBe(false);
  expect((await runner.fetch(request("a"))).status).toBe(503);
});

it("closes only the named session even with a long pi-env error", async () => {
  const { runner, upgrade } = bridge();
  const daemon = await upgrade();
  const a = await upgrade("a");
  const b = await upgrade("b");
  await a.message(runner, "ready");
  await b.message(runner, "ready");
  await daemon.message(
    runner,
    JSON.stringify({ type: "close", sessionId: "a", reason: "é".repeat(80) }),
  );
  expect(a.reason).toBe("é".repeat(61));
  expect(b.readyState).toBe(WebSocket.OPEN);
  expect(runner.isOnline()).toBe(true);
});

for (const first of ["daemon", "agent"]) {
  it.each(["close", "error"] as const)(
    `ignores old messages and late %s callbacks (${first} first) after a reconnect and wake`,
    async (event) => {
      const { upgrade, wake } = bridge();
      const oldDaemon = await upgrade();
      const oldAgent = await upgrade("a");
      const daemon = await upgrade();
      const agent = await upgrade("a");
      const runner = wake();
      const bytes = new Uint8Array([1, 2, 3]);
      const frame = encodeRunnerDataFrame("a", bytes);
      await oldAgent.message(runner, "ready");
      await oldAgent.message(runner, bytes.buffer);
      await oldDaemon.message(runner, hello);
      await oldDaemon.message(runner, frame.slice().buffer);
      await oldDaemon.message(runner, JSON.stringify({ type: "close", sessionId: "a" }));
      const order = first === "daemon" ? [oldDaemon, oldAgent] : [oldAgent, oldDaemon];
      for (const socket of order) {
        await socket.end(runner, event);
      }
      expect(online()).toEqual([true, true]);
      expect(runner.isOnline()).toBe(true);
      expect(agent.readyState).toBe(WebSocket.OPEN);
      expect(agent.sent).toEqual([]);
      expect(daemon.sent).toEqual([]);
      await agent.message(runner, "ready");
      await agent.message(runner, "ready");
      await agent.message(runner, bytes.buffer);
      await daemon.message(runner, frame.slice().buffer);
      expect(agent.sent).toEqual([bytes]);
      expect(daemon.sent).toEqual([{ type: "open", sessionId: "a", token: "token" }, frame]);
      await agent.end(runner, event);
      expect(daemon.sent.at(-1)).toEqual({
        type: "close",
        sessionId: "a",
        reason: event === "close" ? "closed" : "socket error",
      });
    },
  );
}
