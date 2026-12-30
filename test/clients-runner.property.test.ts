import type { RunnerControlMessage } from "../src/runner-protocol.ts";
import { EventEmitter } from "node:events";
import { expect, it, vi } from "vite-plus/test";
import { runOutboundRunner } from "../cli/runner.ts";
import { decodeRunnerDataFrame, parseRunnerControlMessage } from "../src/runner-protocol.ts";
import { fc } from "./property.ts";

class Pipe extends EventEmitter {
  writes: Array<Uint8Array> = [];
  write(bytes: Uint8Array) {
    this.writes.push(bytes);
  }
}

class Child extends EventEmitter {
  stdin = new Pipe();
  stdout = new EventEmitter();
  stderr = new EventEmitter();
  kills = 0;
  kill() {
    this.kills++;
  }
}

const children: Array<Child> = [];
vi.mock("node:child_process", () => ({
  execFileSync() {},
  spawn(_bin: string, _args: Array<string>, { cwd }: { cwd: string }) {
    if (cwd.includes("\0")) {
      throw new TypeError("Invalid cwd");
    }
    const child = new Child();
    children.push(child);
    return child;
  },
}));

const sockets: Array<Link> = [];
class Link extends EventEmitter {
  static OPEN = 1;
  readyState = 0;
  addEventListener = this.on;
  sent: Array<unknown> = [];
  constructor() {
    super();
    sockets.push(this);
  }
  open() {
    this.readyState = Link.OPEN;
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
  receive(data: RunnerControlMessage | Uint8Array) {
    this.emit("message", { data: ArrayBuffer.isView(data) ? data : JSON.stringify(data) });
  }
}

function currentLink() {
  const ws = sockets.at(-1);
  if (!ws) {
    throw new Error("No runner socket");
  }
  return ws;
}

async function daemon(shareNetwork: boolean, run: (stop: () => void) => Promise<void>) {
  children.length = sockets.length = 0;
  const listeners = process.listeners("SIGTERM");
  const log = vi.spyOn(console, "log").mockImplementation(() => {});
  vi.stubGlobal("WebSocket", Link);
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
  const running = runOutboundRunner({
    runnerId: "office",
    token: "dummy",
    cwd: "/work",
    workerUrl: "https://worker.test",
    shareNetwork,
  });
  const stop = process.listeners("SIGTERM").find((fn) => !listeners.includes(fn));
  try {
    if (!stop) {
      await running;
      throw new Error("Missing signal handler");
    }
    await run(() => stop("SIGTERM"));
  } finally {
    stop?.("SIGTERM");

    await vi.runAllTimersAsync();
    vi.useRealTimers();
    vi.unstubAllGlobals();
    log.mockRestore();
    await running;
    expect(process.listeners("SIGTERM")).toEqual(listeners);
  }
}

it("retries dropped connections once, resets backoff on open and stops even during backoff", async () => {
  await fc.assert(
    fc.asyncProperty(
      fc.array(fc.boolean(), { maxLength: 12 }),
      fc.boolean(),
      fc.boolean(),
      async (opens, shareNetwork, stopOnline) => {
        await daemon(shareNetwork, async (stop) => {
          let failures = 0;
          for (const opened of opens) {
            const ws = currentLink();
            if (opened) {
              failures = 0;
              ws.open();
              await vi.advanceTimersByTimeAsync(25_000);
              expect(ws.sent).toMatchObject([
                {
                  type: "hello",
                  cwd: "/work",
                  capabilities: shareNetwork
                    ? ["pi-env", "rex", "network", "connect"]
                    : ["pi-env", "rex"],
                },
                { type: "ping" },
              ]);
              ws.receive({ type: "open", sessionId: "a", token: "dummy" });
            }
            const count = sockets.length;
            ws.emit("error", new Error("dropped"));
            ws.close();
            await vi.advanceTimersByTimeAsync(Math.min(30_000, 1000 * 2 ** failures++) - 1);
            expect(sockets).toHaveLength(count);
            expect(children.every((child) => child.kills === 1)).toBe(true);
            await vi.advanceTimersByTimeAsync(1);
            expect(sockets).toHaveLength(count + 1);
            expect(vi.getTimerCount()).toBe(0);
          }
          const ws = currentLink();
          if (stopOnline) {
            ws.open();
          } else {
            ws.close();
            await vi.advanceTimersByTimeAsync(0);
          }
          stop();
          await vi.advanceTimersByTimeAsync(0);
          expect(vi.getTimerCount()).toBe(0);
          expect(currentLink()).toBe(ws);
        });
      },
    ),
  );
});
