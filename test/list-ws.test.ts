import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { webRefusal, webRequest } from "../src/web.ts";
import { Control, fake, nodeState } from "./node-worker.ts";

type StoredAttachment = {
  kind: string;
  owner?: string;
  sessionId?: string;
  expiresAt?: number;
};

class FakeSocket {
  readyState: number = WebSocket.OPEN;
  sent: Array<string> = [];
  closed: Array<{ code?: number; reason?: string }> = [];
  throwOnSend = false;
  #attachment: StoredAttachment | undefined;

  serializeAttachment(value: StoredAttachment): void {
    this.#attachment = structuredClone(value);
  }

  deserializeAttachment(): StoredAttachment | undefined {
    return this.#attachment;
  }

  send(data: string): void {
    if (this.throwOnSend) {
      throw new Error("socket dying");
    }
    this.sent.push(data);
  }

  close(code?: number, reason?: string): void {
    this.closed.push({ code, reason });
    this.readyState = WebSocket.CLOSED;
  }
}

const owner = "ada";
const env = fake<Env>({
  OWNER: owner,
  TIME_ZONE: "UTC",
  API_TOKEN: "token",
  DOMAIN: "",
  PORTAL_DOMAIN: "",
});

function createControlWithSockets(name = "control") {
  const base = nodeState(name);
  const sockets = new Map<FakeSocket, Array<string>>();
  const state = fake<DurableObjectState>({
    ...base,
    acceptWebSocket: (ws: FakeSocket, tags: Array<string>) => {
      sockets.set(ws, tags);
    },
    getWebSockets: (tag?: string) =>
      [...sockets].flatMap(([ws, tags]) =>
        ws.readyState !== WebSocket.CLOSED && (tag === undefined || tags.includes(tag)) ? [ws] : [],
      ),
  });
  const control = new Control(state, env);
  const upgrade = (headers: Record<string, string> = {}, path = "/list-events") => {
    const request = new Request(`https://control.internal${path}`, {
      headers: { upgrade: "websocket", ...headers },
    });
    const response = control.listEvents.onWebSocketUpgrade({ request });
    const socket = response?.status === 101 ? [...sockets.keys()].at(-1) : undefined;
    return { response, socket, tags: socket ? sockets.get(socket) : undefined };
  };
  return { control, sockets, upgrade };
}

const flushMicrotasks = async () => {
  await Promise.resolve();
  await Promise.resolve();
};

const spawn = (control: Control, id: string) =>
  control.spawnAgent({
    id,
    owner,
    requester: owner,
    name: id,
    task: "plan",
    model: "test",
    status: "idle",
    workspaceSharing: "private",
  });

function askWeb(method: string, path: string, headers: Record<string, string> = {}) {
  const url = new URL(`https://agents.example${path}`);
  const web = webRequest(url, true);
  if (web?.kind !== "api") {
    throw new Error(`${path} is not a web API route`);
  }
  return webRefusal(new Request(url, { method, headers }), web.url);
}

describe("web.ts /api/list/events socket routing", () => {
  it("allows same-origin WebSocket upgrades to /api/list/events and rejects invalid calls", () => {
    const own = { origin: "https://agents.example" };
    const ws = { upgrade: "websocket" };

    expect(askWeb("GET", "/api/list/events", { ...own, ...ws })).toBeUndefined();
    expect(askWeb("GET", "/api/list/events", { origin: "https://evil.example", ...ws })).toBe(
      "sent from another site",
    );
    expect(askWeb("GET", "/api/list/events", ws)).toBe("sent from another site");
    expect(askWeb("GET", "/api/list/events", own)).toBe("not available here");
    expect(askWeb("POST", "/api/list/events", { ...own, ...ws })).toBe("not available here");
    expect(askWeb("GET", "/api/list/events/extra", { ...own, ...ws })).toBe("not available here");
  });
});

describe("Control list-events WebSocket capability", () => {
  beforeEach(() => {
    vi.stubGlobal(
      "WebSocketPair",
      class {
        0 = {};
        1 = new FakeSocket();
      },
    );
    // Node's built-in Response rejects status 101.
    vi.stubGlobal(
      "Response",
      class {
        readonly status: number;
        readonly webSocket?: unknown;
        constructor(
          readonly body: unknown,
          init?: ResponseInit & { webSocket?: unknown },
        ) {
          this.status = init?.status ?? 200;
          this.webSocket = init?.webSocket;
        }
      },
    );
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it("accepts /list-events upgrades with owner/session tags and rejects mismatches or expired sessions", () => {
    const { control, upgrade } = createControlWithSockets();
    expect(upgrade({}, "/other").response).toBeUndefined();
    expect(upgrade({ "x-owner": "bob" }).response?.status).toBe(403);
    expect(upgrade({ "x-session-expires-at": String(Date.now() - 1) }).response?.status).toBe(401);

    const future = Date.now() + 60_000;
    const accepted = upgrade({
      "x-owner": owner,
      "x-web-session-id": "sess-1",
      "x-session-expires-at": String(future),
    });
    expect(accepted.response?.status).toBe(101);
    expect(accepted.tags).toEqual(["list", "owner:ada", "session:sess-1"]);
    expect(accepted.socket?.deserializeAttachment()).toEqual({
      kind: "list",
      owner: "ada",
      sessionId: "sess-1",
      expiresAt: future,
    });

    const tokenSocket = upgrade({ "x-owner": owner });
    expect(tokenSocket.response?.status).toBe(101);
    expect(tokenSocket.tags).toEqual(["list", "owner:ada"]);

    // Ping/pong and close/error handling on owned vs foreign sockets.
    const owned = accepted.socket;
    if (owned === undefined) {
      throw new Error("Expected accepted socket");
    }
    expect(control.listEvents.onWebSocketMessage(fake<WebSocket>(owned), "ping")).toBe(true);
    expect(owned.sent).toEqual(["pong"]);
    expect(control.listEvents.onWebSocketMessage(fake<WebSocket>(owned), "ignore-me")).toBe(true);
    expect(owned.sent).toEqual(["pong"]);

    const foreign = new FakeSocket();
    foreign.serializeAttachment({ kind: "other" });
    expect(control.listEvents.onWebSocketMessage(fake<WebSocket>(foreign), "ping")).toBe(false);
    expect(control.listEvents.onWebSocketClose(fake<WebSocket>(foreign), 1000, "")).toBe(false);
    expect(control.listEvents.onWebSocketError(fake<WebSocket>(foreign))).toBe(false);

    expect(control.listEvents.onWebSocketClose(fake<WebSocket>(owned), 1005, "gone")).toBe(true);
    expect(owned.closed).toEqual([{ code: 1000, reason: "gone" }]);
  });

  it("coalesces multiple mutations in one turn into a single poke and skips dying or expired sockets", async () => {
    vi.useFakeTimers();
    const now = Date.now();
    const { control, upgrade } = createControlWithSockets();

    const liveA = upgrade({
      "x-owner": owner,
      "x-web-session-id": "s1",
      "x-session-expires-at": String(now + 60_000),
    }).socket;
    const liveB = upgrade({ "x-owner": owner }).socket;
    const dying = upgrade({ "x-owner": owner }).socket;
    const expiring = upgrade({
      "x-owner": owner,
      "x-web-session-id": "s-exp",
      "x-session-expires-at": String(now + 1000),
    }).socket;
    if (!liveA || !liveB || !dying || !expiring) {
      throw new Error("Expected sockets");
    }
    dying.throwOnSend = true;

    // Multiple synchronous mutations in one turn should coalesce to a single "1" frame.
    spawn(control, "a1");
    spawn(control, "a2");
    control.nameAgent(owner, "a1", "Renamed", "task");
    control.pinAgent(owner, "a1", true);
    control.keepDraft("a1", { message: '["hi"]', at: now });
    await flushMicrotasks();

    expect(liveA.sent).toEqual(["1"]);
    expect(liveB.sent).toEqual(["1"]);
    expect(expiring.sent).toEqual(["1"]);

    // Advance past expiring socket's deadline, then mutate approvals.
    vi.setSystemTime(now + 2000);
    await control.requestApproval("a1", {
      owner,
      requester: owner,
      taskId: "t1",
      key: "k1",
      tool: "mail",
      argumentsJson: "{}",
      until: now + 60_000,
    });
    await flushMicrotasks();

    expect(liveA.sent).toEqual(["1", "1"]);
    expect(liveB.sent).toEqual(["1", "1"]);
    expect(expiring.sent).toEqual(["1"]);
    expect(expiring.closed).toEqual([{ code: 4401, reason: "session expired" }]);

    // Draft drop and approval withdrawal also poke.
    control.dropDraft("a1");
    await flushMicrotasks();
    expect(liveA.sent).toEqual(["1", "1", "1"]);

    expect(control.closeUndelivered("a1", "t1", "k1")).toBe(false);
    await flushMicrotasks();
    expect(liveA.sent).toEqual(["1", "1", "1", "1"]);
  });

  it("closes revoked session sockets immediately with 4401 on removePushDevicesForSession", () => {
    const { control, upgrade } = createControlWithSockets();
    const s1a = upgrade({ "x-owner": owner, "x-web-session-id": "s1" }).socket;
    const s1b = upgrade({ "x-owner": owner, "x-web-session-id": "s1" }).socket;
    const s2 = upgrade({ "x-owner": owner, "x-web-session-id": "s2" }).socket;
    const token = upgrade({ "x-owner": owner }).socket;
    if (!s1a || !s1b || !s2 || !token) {
      throw new Error("Expected sockets");
    }

    control.removePushDevicesForSession("s1");
    expect(s1a.closed).toEqual([{ code: 4401, reason: "session revoked" }]);
    expect(s1b.closed).toEqual([{ code: 4401, reason: "session revoked" }]);
    expect(s2.closed).toEqual([]);
    expect(token.closed).toEqual([]);

    // Revoking all sessions closes remaining session-bound sockets but leaves sessionless sockets open.
    control.removePushDevicesForSession();
    expect(s2.closed).toEqual([{ code: 4401, reason: "session revoked" }]);
    expect(token.closed).toEqual([]);
  });
});
