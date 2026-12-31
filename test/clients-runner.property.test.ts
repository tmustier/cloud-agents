import type { RunnerControlMessage } from "../src/runner-protocol.ts";
import { EventEmitter } from "node:events";
import { expect, it, vi } from "vite-plus/test";
import { runOutboundRunner } from "../cli/runner.ts";
import {
  decodeRunnerDataFrame,
  encodeRunnerDataFrame,
  parseRunnerControlMessage,
} from "../src/runner-protocol.ts";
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
    if (cwd === "/exhausted") {
      throw new Error("spawn EAGAIN");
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
            if (opened) {
              ws.receive({ type: "open", sessionId: "late", token: "dummy" });
            }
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

const action = fc.record({
  sessionId: fc.constantFrom("a", "b"),
  kind: fc.constantFrom(
    "open",
    "open",
    "close",
    "exit",
    "write",
    "pipeError",
    "pipeErrorKilled",
    "spawnError",
    "missingDir",
  ),
  payload: fc.uint8Array({ maxLength: 16 }),
});

it("only the live child can read, reply or close its session, even after a failed start or late exit", async () => {
  await fc.assert(
    fc.asyncProperty(fc.array(action, { minLength: 1, maxLength: 24 }), async (actions) => {
      await daemon(false, async () => {
        const ws = currentLink();
        ws.open();
        const live = new Map<string, Child>();
        const retiring = new Set<Child>();
        for (const { kind, sessionId, payload } of actions) {
          ws.sent.length = 0;
          const child = live.get(sessionId);
          const count = children.length;
          if (kind === "open" || kind === "spawnError" || kind === "missingDir") {
            ws.receive({
              type: "open",
              sessionId,
              token: "dummy",
              cwd: kind === "spawnError" ? "/exhausted" : "/work",
            });
            if (child) {
              expect(children).toHaveLength(count);
              expect(ws.sent).toEqual([]);
            } else if (kind === "spawnError") {
              expect(ws.sent).toMatchObject([{ type: "close", sessionId }]);
            } else {
              const started = children[count];
              if (!started) {
                throw new Error("No child");
              }
              if (kind === "missingDir") {
                started.emit("error", new Error("ENOENT"));
                started.emit("close", 1);
                expect(ws.sent).toMatchObject([{ type: "close", sessionId }]);
              } else {
                started.emit("spawn");
                live.set(sessionId, started);
                expect(ws.sent).toEqual([{ type: "opened", sessionId }]);
              }
            }
          } else if (kind === "write") {
            ws.receive(encodeRunnerDataFrame(sessionId, payload));
            for (const proc of children) {
              expect(proc.stdin.writes.splice(0)).toEqual(child === proc ? [payload] : []);
            }
          } else if (child) {
            live.delete(sessionId);
            if (kind === "close") {
              ws.receive({ type: "close", sessionId });
              expect(child.kills).toBe(1);
              retiring.add(child);
              expect(ws.sent).toEqual([]);
            } else {
              if (kind !== "exit") {
                child.stdin.emit("error", new Error("write EPIPE"));
                expect(child.kills).toBe(1);
                expect(ws.sent).toEqual([]);
              }
              if (kind === "pipeErrorKilled") {
                child.emit("close", null, "SIGTERM");
              } else {
                child.emit("close", 3);
              }
              expect(ws.sent).toEqual([
                {
                  type: "close",
                  sessionId,
                  reason:
                    kind === "pipeErrorKilled"
                      ? "pi-env input error: write EPIPE"
                      : "pi-env exited (3)",
                },
              ]);
            }
          }
          ws.sent.length = 0;
          for (const proc of retiring) {
            proc.stdout.emit("data", Buffer.from(payload));
            proc.stderr.emit("data", Buffer.from("late"));
            if (child !== proc) {
              proc.emit("close", null);
              retiring.delete(proc);
            }
          }
          for (const proc of live.values()) {
            proc.stdout.emit("data", Buffer.from(payload));
            proc.stderr.emit("data", Buffer.from("log"));
          }
          expect(ws.sent).toEqual(
            [...live.keys()].flatMap((id) => [
              { sessionId: id, payload },
              { type: "log", sessionId: id, line: "log" },
            ]),
          );
        }
      });
    }),
  );
});
