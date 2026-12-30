import { EventEmitter } from "node:events";
import { expect, it, vi } from "vite-plus/test";
import { runShell } from "../cli/shell.ts";
import { parseTerminalMessage, TERMINAL_CLOSED } from "../src/terminal.ts";
import { fc } from "./property.ts";

const size = fc.record({
  cols: fc.integer({ min: 1, max: 300 }),
  rows: fc.integer({ min: 1, max: 100 }),
});
const event = fc.oneof(
  fc.record({ type: fc.constant("resize"), size }),
  fc.record({ type: fc.constant("ready") }),
  fc.record({ type: fc.constant("keys"), bytes: fc.uint8Array({ minLength: 1, maxLength: 20 }) }),
  fc.record({ type: fc.constant("print"), bytes: fc.uint8Array({ minLength: 1, maxLength: 20 }) }),
);
const ending = fc.constantFrom("exit", "failed", "elsewhere", "lost", "closing", "bad frame");

it("shell keys go once and only while live, at the latest size; every ending gives the terminal back", async () => {
  await fc.assert(
    fc.asyncProperty(
      size,
      fc.array(event, { maxLength: 20 }),
      ending,
      fc.nat(255),
      async (initial, events, end, code) => {
        const stdin = Object.assign(new EventEmitter(), {
          isTTY: true,
          raw: false,
          setRawMode(on: boolean) {
            this.raw = on;
          },
          resume() {},
          pause() {},
        });
        const printed: Array<number> = [];
        const stdout = Object.assign(new EventEmitter(), {
          isTTY: true,
          columns: initial.cols,
          rows: initial.rows,
          write(data: Uint8Array | string, done: () => void) {
            if (typeof data !== "string") {
              printed.push(...data);
            }
            done();
          },
        });
        const stderr = {
          write(_text: string, done?: () => void) {
            done?.();
          },
        };
        const sent: Array<number> = [];
        let remote = initial;
        let acknowledged = 0;
        const sockets: Array<Socket> = [];
        class Socket extends EventEmitter {
          static OPEN = 1;
          static CLOSING = 2;
          static CLOSED = 3;
          readyState = Socket.OPEN;
          addEventListener = this.on;
          constructor(url: string) {
            super();
            sockets.push(this);
            const params = new URL(url).searchParams;
            remote = { cols: Number(params.get("cols")), rows: Number(params.get("rows")) };
          }
          close() {
            this.readyState = Socket.CLOSED;
          }
          send(data: string | Uint8Array) {
            if (typeof data !== "string") {
              sent.push(...data);
              return;
            }
            const message = parseTerminalMessage(data);
            if (message?.type === "resize") {
              remote = { cols: message.cols, rows: message.rows };
            }
            if (message?.type === "ack") {
              acknowledged += message.bytes;
            }
          }
        }
        vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
        vi.stubGlobal("WebSocket", Socket);
        vi.stubGlobal(
          "process",
          Object.create(process, {
            stdin: { value: stdin },
            stdout: { value: stdout },
            stderr: { value: stderr },
          }),
        );
        try {
          const running = runShell("https://worker.example", "test", "agent");
          const socket = sockets[0];
          if (!socket) {
            throw new Error("No socket");
          }
          const frame = (data: string | ArrayBufferLike) => socket.emit("message", { data });
          const typed: Array<number> = [];
          const shown: Array<number> = [];
          let live = false;
          for (const step of events) {
            if (step.type === "ready") {
              frame('{"type":"live"}');
              live = true;
            } else if (step.type === "resize") {
              stdout.columns = step.size.cols;
              stdout.rows = step.size.rows;
              stdout.emit("resize");
            } else if (step.type === "keys") {
              stdin.emit("data", Buffer.from(step.bytes));
              if (live) {
                typed.push(...step.bytes);
              }
            } else {
              frame(step.bytes.slice().buffer);
              shown.push(...step.bytes);
            }
            expect(stdin.raw).toBe(live);
            expect(stdin.listenerCount("data")).toBe(Number(live));
            if (live) {
              expect(remote).toEqual({ cols: stdout.columns, rows: stdout.rows });
            }
          }
          if (end === "closing") {
            socket.readyState = Socket.CLOSING;
            vi.advanceTimersToNextTimer();
          } else if (end === "bad frame") {
            frame("{");
          } else if (end === "lost") {
            socket.emit("error");
          } else if (end === "elsewhere") {
            socket.emit("close", { code: TERMINAL_CLOSED.elsewhere });
          } else {
            frame(JSON.stringify({ type: end, code, reason: "ended" }));
          }
          frame('{"type":"live"}');
          stdin.emit("data", Buffer.from("later"));
          expect(stdin.raw).toBe(false);
          expect(stdin.listenerCount("data")).toBe(0);
          expect(stdout.listenerCount("resize")).toBe(0);
          expect(vi.getTimerCount()).toBe(0);
          expect(printed).toEqual(shown);
          expect(acknowledged).toBe(shown.length);
          expect(sent).toEqual(typed);
          expect(await running).toBe(end === "exit" ? code : 1);
        } finally {
          vi.unstubAllGlobals();
          vi.useRealTimers();
        }
      },
    ),
  );
});
