import { afterEach, beforeEach, expect, vi } from "vite-plus/test";
import {
  agentOnReady,
  attachmentOnClosing,
  daemonOnHello,
  readAttachment,
  Runner,
} from "../src/runner.ts";
import { parseRunnerControlMessage } from "../src/runner-protocol.ts";

const presence = vi.hoisted(() =>
  vi.fn(async (_owner: string, _id: string, _update: { online: boolean }) => {}),
);
const tokenHash = vi.hoisted(() =>
  vi.fn<() => Promise<string | undefined>>(async () => "valid-hash"),
);
vi.mock("cloudflare:workers", () => ({
  DurableObject: class {
    constructor(
      readonly ctx: unknown,
      readonly env: unknown,
    ) {}
  },
  exports: {
    Control: {
      getByName: () => ({
        updateRunnerPresence: presence,
        runnerTokenHash: tokenHash,
      }),
    },
  },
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
  tokenHash.mockReset();
  tokenHash.mockResolvedValue("valid-hash");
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
  } else {
    headers.set("x-runner-token-hash", "valid-hash");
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

export {
  agentOnReady,
  attachmentOnClosing,
  bridge,
  daemonOnHello,
  hello,
  online,
  readAttachment,
  request,
  tokenHash,
};
