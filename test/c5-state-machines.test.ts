import { EventEmitter } from "node:events";
import type Os from "node:os";
import { Duplex } from "node:stream";
import { setImmediate } from "node:timers/promises";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { attachBrowserProxyConnection } from "../container/desktop/browser-proxy.ts";
import { SharedNetwork } from "../cli/network.ts";
import { runOutboundRunner } from "../cli/runner.ts";
import { runShell } from "../cli/shell.ts";
import { e2bExec } from "../src/e2b-process.ts";
import { GuestNetwork } from "../src/guest-network.ts";
import { sailboxInput } from "../src/sailbox-stdin.ts";
import { SandboxTerminal } from "../src/terminal.ts";
import {
  decodeRunnerDataFrame,
  encodeRunnerDataFrame,
  parseRunnerControlMessage,
} from "../src/runner-protocol.ts";

class MockPipe extends EventEmitter {
  destroyed = false;
  writes: Array<Uint8Array> = [];
  write(bytes: Uint8Array) {
    this.writes.push(bytes);
  }
}

class MockChild extends EventEmitter {
  stdin = new MockPipe();
  stdout = new EventEmitter();
  stderr = new EventEmitter();
  kills = 0;
  kill() {
    this.kills++;
  }
}

const spawnedChildren: Array<MockChild> = [];
vi.mock("node:child_process", () => ({
  execFileSync() {},
  spawn() {
    const child = new MockChild();
    spawnedChildren.push(child);
    return child;
  },
}));

const dnsLookups: Array<PromiseWithResolvers<Array<{ address: string }>>> = [];
vi.mock("node:dns/promises", () => ({
  lookup() {
    const q = Promise.withResolvers<Array<{ address: string }>>();
    dnsLookups.push(q);
    return q.promise;
  },
}));
vi.mock("node:os", async (original) => ({
  ...(await original<typeof Os>()),
  networkInterfaces: () => ({}),
}));

class MockHttpRequest extends EventEmitter {
  destroyed = false;
  writes: Array<Uint8Array> = [];
  writeError?: Error;
  setTimeout() {}
  write(chunk: Uint8Array, cb?: (err?: Error | null) => void) {
    if (this.writeError) {
      cb?.(this.writeError);
      return;
    }
    this.writes.push(chunk);
    cb?.(null);
  }
  end() {}
  destroy(err?: Error) {
    this.destroyed = true;
    if (err) {
      this.emit("error", err);
    }
    this.emit("close");
  }
}

const httpRequests: Array<MockHttpRequest> = [];
vi.mock("node:https", () => ({
  request: () => {
    const req = new MockHttpRequest();
    httpRequests.push(req);
    return req;
  },
}));

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("cli/runner spawning vs opened framing", () => {
  it("buffers early binary frames while spawning and flushes them once spawned", async () => {
    spawnedChildren.length = 0;
    const sockets: Array<FakeLink> = [];
    class FakeLink extends EventEmitter {
      static OPEN = 1;
      readyState = 0;
      addEventListener = this.on;
      sent: Array<unknown> = [];
      constructor() {
        super();
        sockets.push(this);
      }
      open() {
        this.readyState = FakeLink.OPEN;
        this.emit("open");
      }
      close() {
        this.readyState = 3;
        this.emit("close", { code: 1000 });
      }
      send(data: string | Uint8Array) {
        this.sent.push(
          typeof data === "string" ? parseRunnerControlMessage(data) : decodeRunnerDataFrame(data),
        );
      }
    }
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const listeners = process.listeners("SIGTERM");
    vi.stubGlobal("WebSocket", FakeLink);
    const running = runOutboundRunner({
      runnerId: "dev",
      token: "tok",
      cwd: "/tmp",
      workerUrl: "https://worker.test",
    });
    const stop = process.listeners("SIGTERM").find((fn) => !listeners.includes(fn));
    try {
      const ws = sockets[0];
      if (!ws) {
        throw new Error("No socket");
      }
      ws.open();
      ws.emit("message", {
        data: JSON.stringify({ type: "open", sessionId: "s1", token: "t1" }),
      });
      const child = spawnedChildren[0];
      if (!child) {
        throw new Error("No child");
      }
      const first = new Uint8Array([1, 2]);
      const second = new Uint8Array([3, 4]);
      ws.emit("message", { data: encodeRunnerDataFrame("s1", first) });
      ws.emit("message", { data: encodeRunnerDataFrame("s1", second) });
      // Still spawning: stdin has not received writes yet.
      expect(child.stdin.writes).toEqual([]);
      child.emit("spawn");
      expect(child.stdin.writes).toEqual([first, second]);
      expect(ws.sent).toContainEqual({ type: "opened", sessionId: "s1" });
    } finally {
      stop?.("SIGTERM");
      await running;
      log.mockRestore();
    }
  });
});

describe("cli/network post-response upload error handling", () => {
  it("does not emit post-response failed frame when upload errors after response headers", async () => {
    dnsLookups.length = 0;
    httpRequests.length = 0;
    const sent: Array<unknown> = [];
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- test double for WebSocket.
    const ws = {
      readyState: WebSocket.OPEN,
      send: (data: string | Uint8Array) => {
        sent.push(
          typeof data === "string" ? parseRunnerControlMessage(data) : decodeRunnerDataFrame(data),
        );
      },
    } as WebSocket;

    const network = new SharedNetwork();
    network.control(ws, {
      type: "request",
      id: "net:1",
      method: "POST",
      url: "https://example.com/upload",
      headers: [],
    });
    dnsLookups[0]?.resolve([{ address: "1.2.3.4" }]);
    await setImmediate();
    const req = httpRequests[0];
    if (!req) {
      throw new Error("No request");
    }

    const responseStream = Object.assign(new EventEmitter(), {
      statusCode: 200,
      rawHeaders: ["content-type", "text/plain"],
      complete: true,
      async *[Symbol.asyncIterator]() {
        await setImmediate();
        yield Buffer.from("ok");
      },
    });
    req.emit("response", responseStream);
    await setImmediate();

    // Now simulate an upload write error after response headers were already sent.
    req.writeError = new Error("EPIPE");
    network.data("net:1", new Uint8Array([1, 2, 3]));
    await setImmediate();
    await setImmediate();

    expect(req.destroyed).toBe(false);
    expect(sent).not.toContainEqual({ type: "failed", id: "net:1" });
    expect(sent[0]).toEqual({
      type: "response",
      id: "net:1",
      status: 200,
      headers: [["content-type", "text/plain"]],
    });
    network.disconnect();
  });
});

describe("cli/shell raw mode lifecycle", () => {
  it("does not call setRawMode(false) when finishing before live", async () => {
    const rawCalls: Array<boolean> = [];
    const stdin = Object.assign(new EventEmitter(), {
      isTTY: true,
      setRawMode(on: boolean) {
        rawCalls.push(on);
      },
      resume() {},
      pause() {},
    });
    const stdout = Object.assign(new EventEmitter(), {
      isTTY: true,
      columns: 80,
      rows: 24,
      write(_data: Uint8Array | string, done: () => void) {
        done();
      },
    });
    const stderr = {
      write(_text: string, done?: () => void) {
        done?.();
      },
    };
    const sockets: Array<FakeSocket> = [];
    class FakeSocket extends EventEmitter {
      static OPEN = 1;
      static CLOSING = 2;
      static CLOSED = 3;
      readyState = FakeSocket.OPEN;
      addEventListener = this.on;
      constructor() {
        super();
        sockets.push(this);
      }
      send() {}
      close() {
        this.readyState = FakeSocket.CLOSED;
      }
    }
    vi.stubGlobal("WebSocket", FakeSocket);
    vi.stubGlobal(
      "process",
      Object.create(process, {
        stdin: { value: stdin },
        stdout: { value: stdout },
        stderr: { value: stderr },
      }),
    );
    const done = runShell("https://worker.example", "tok", "a1");
    sockets[0]?.emit("message", { data: JSON.stringify({ type: "failed", reason: "denied" }) });
    expect(await done).toBe(1);
    expect(rawCalls).toEqual([]);
  });
});

describe("SandboxTerminal lifecycle & attach-vs-expire/end races", () => {
  it("closes a late-resolving shell if end() is called during starting, and exposes explicit phases", async () => {
    vi.useFakeTimers();
    const opening = Promise.withResolvers<{
      replay: Array<Uint8Array>;
      stdout: ReadableStream<Uint8Array>;
      exitCode: Promise<number | undefined>;
      write: () => void;
      close: () => void;
      resize: () => void;
    }>();
    let closedLate = false;
    const terminal = new SandboxTerminal({
      open: () => opening.promise,
      kept: { remember: () => {}, expire: async () => {} },
      onInput: () => {},
      onQuiet: async () => {},
      keepAlive: async () => {},
    });
    expect(terminal.phase).toBe("idle");
    const sent: Array<string> = [];
    const { shown } = terminal.attach(
      {
        send: (data) => sent.push(String(data)),
        close: () => {},
      },
      { cols: 80, rows: 24 },
    );
    expect(terminal.phase).toBe("starting");
    terminal.end();
    expect(terminal.phase).toBe("closed");

    opening.resolve({
      replay: [],
      stdout: new ReadableStream({ start() {} }),
      exitCode: new Promise(() => {}),
      write: () => {},
      close: () => {
        closedLate = true;
      },
      resize: () => {},
    });
    await shown;
    expect(closedLate).toBe(true);
    expect(terminal.phase).toBe("closed");
  });
});

describe("sailbox-stdin concurrent connect deduplication", () => {
  it("deduplicates concurrent connect() calls and closes late socket if closed while connecting", async () => {
    let openCalls = 0;
    const pending = Promise.withResolvers<FakeInputSocket | undefined>();
    class FakeInputSocket extends EventTarget<WebSocketEventMap> {
      accepted = false;
      closed = false;
      accept() {
        this.accepted = true;
      }
      send() {}
      close() {
        this.closed = true;
      }
    }
    const stream = sailboxInput(() => {
      openCalls++;
      return pending.promise;
    }, "exec-1");
    expect(stream.phase).toBe("idle");
    const w1 = stream.write(new Uint8Array([1]), 0);
    const w2 = stream.write(new Uint8Array([2]), 1);
    expect(stream.phase).toBe("connecting");
    expect(openCalls).toBe(1);

    stream.close();
    expect(stream.phase).toBe("closed");
    const lateSocket = new FakeInputSocket();
    pending.resolve(lateSocket);
    expect(await w1).toBe(0);
    expect(await w2).toBe(1);
    expect(lateSocket.closed).toBe(true);
  });
});

function envFrame(json: string) {
  const data = new TextEncoder().encode(json);
  const frame = new Uint8Array(5 + data.length);
  new DataView(frame.buffer).setUint32(1, data.length);
  frame.set(data, 5);
  return frame;
}

function endFrame() {
  const data = new TextEncoder().encode("{}");
  const frame = new Uint8Array(5 + data.length);
  frame[0] = 2;
  new DataView(frame.buffer).setUint32(1, data.length);
  frame.set(data, 5);
  return frame;
}

function makeBrowser() {
  const written: Array<string> = [];
  const browser = new Duplex({
    read() {},
    write(chunk: Buffer, _enc, cb) {
      written.push(chunk.toString("utf8"));
      cb();
    },
  });
  return { browser, written };
}

function makeRelay() {
  return {
    binaryType: "arraybuffer" as "arraybuffer" | "blob",
    readyState: WebSocket.OPEN,
    closed: false,
    sent: [] as Array<unknown>,
    onclose: null as (() => void) | null,
    onerror: null as (() => void) | null,
    onmessage: null as ((event: { data: unknown }) => void) | null,
    send(data: unknown) {
      this.sent.push(data);
    },
    close() {
      this.closed = true;
    },
  };
}

describe("e2b-process proxyPipe burst/closing state", () => {
  it("flushes bursts and closes stdin cleanly in proxyInput mode", async () => {
    const methods: Array<string> = [];
    let finishStart: (() => void) | undefined;
    const request = async (path: string, init: RequestInit) => {
      const method = path.split("/").at(-1) ?? "";
      methods.push(method);
      if (method === "Start") {
        const body = new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(envFrame(JSON.stringify({ event: { start: { pid: 42 } } })));
            finishStart = () => {
              controller.enqueue(envFrame(JSON.stringify({ event: { end: { exitCode: 0 } } })));
              controller.enqueue(endFrame());
              controller.close();
            };
          },
        });
        return new Response(body, { status: 200 });
      }
      if (method === "StreamInput") {
        if (init.body !== undefined && init.body !== null) {
          await new Response(init.body).arrayBuffer();
        }
        const ack = new Uint8Array(5);
        const body = new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(ack);
            controller.enqueue(endFrame());
            controller.close();
          },
        });
        return new Response(body, { status: 200 });
      }
      return new Response("{}", { status: 200 });
    };

    const proc = await e2bExec(request, ["cat"], { stdin: "pipe", proxyInput: true });
    const writer = proc.stdin?.getWriter();
    if (!writer) {
      throw new Error("No stdin");
    }
    await writer.write(new TextEncoder().encode("hello"));
    await writer.close();
    finishStart?.();
    expect(await proc.exitCode).toBe(0);
    expect(methods).toEqual(["Start", "StreamInput", "CloseStdin"]);
  });
});

describe("GuestNetwork explicit phase transitions", () => {
  it("tracks idle -> connecting -> connected -> stopped phases", async () => {
    const gn = new GuestNetwork(async () => {
      const stream = new ReadableStream<Uint8Array>({
        start() {},
      });
      return new Response(stream, { status: 200 });
    });
    expect(gn.phase).toBe("idle");
    const ensured = gn.ensure("sb-1");
    expect(gn.phase).toBe("connecting");
    await ensured;
    expect(gn.phase).toBe("connected");
    await gn.disconnect();
    expect(gn.phase).toBe("idle");
  });
});

describe("browser-proxy duplicate handshake rejection", () => {
  it("rejects duplicate relayed JSON handshake frames", () => {
    const { browser, written } = makeBrowser();
    const relay = makeRelay();
    const conn = attachBrowserProxyConnection(
      "example.com:443",
      browser,
      Buffer.alloc(0),
      new Set(),
      { openRelay: () => relay },
    );
    expect(conn.phase).toBe("connecting");
    relay.onmessage?.({ data: JSON.stringify({ status: 200, window: 4, frameBytes: 1024 }) });
    expect(conn.phase).toBe("relayed");
    expect(written).toEqual(["HTTP/1.1 200 Connection Established\r\n\r\n"]);

    // Second handshake must be rejected, destroying the connection without writing another 200.
    relay.onmessage?.({ data: JSON.stringify({ status: 200, window: 4, frameBytes: 1024 }) });
    expect(conn.phase).toBe("closed");
    expect(browser.destroyed).toBe(true);
    expect(written).toEqual(["HTTP/1.1 200 Connection Established\r\n\r\n"]);
  });

  it("rejects duplicate direct handshake and pre-handshake binary/credit frames", () => {
    const { browser: b1, written: w1 } = makeBrowser();
    const relay1 = makeRelay();
    const conn1 = attachBrowserProxyConnection("example.com:443", b1, Buffer.alloc(0), new Set(), {
      openRelay: () => relay1,
    });
    relay1.onmessage?.({ data: new ArrayBuffer(4) });
    expect(conn1.phase).toBe("closed");
    expect(w1[0]).toContain("502 Bad Gateway");

    const { browser: b2 } = makeBrowser();
    const relay2 = makeRelay();
    const directSocket = new Duplex({
      read() {},
      write(_c, _e, cb) {
        cb();
      },
    });
    const conn2 = attachBrowserProxyConnection("example.com:443", b2, Buffer.alloc(0), new Set(), {
      openRelay: () => relay2,
      openDirect: () => directSocket,
    });
    relay2.onmessage?.({ data: "direct" });
    expect(conn2.phase).toBe("directConnecting");
    relay2.onmessage?.({ data: "direct" });
    expect(conn2.phase).toBe("closed");
  });
});
