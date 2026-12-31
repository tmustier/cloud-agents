import { parseJsonObject } from "../src/parse.ts";
import { TERMINAL_CLOSED } from "../src/terminal.ts";
import type { TerminalClientMessage } from "../src/terminal.ts";
import { openAuthenticatedWebSocket } from "./runner.ts";

const PING_MS = 20_000;
// agent-default (not a user rule): 2026-12-29 — the sandbox proxy can leave Node's WebSocket in CLOSING
// without a close event. Check its state while waiting for the shell, and while using it.
const CHECK_CLOSE_MS = 1000;

type ShellClientPhase = "connecting" | "attached" | "live" | "finished";

/** Joins this terminal to the shell in an agent's sandbox, and resolves with the exit code to end with. */
export function runShell(url: string, token: string, agentId: string): Promise<number> {
  const { stdin, stdout } = process;
  if (!stdin.isTTY || !stdout.isTTY) {
    throw new Error("shell needs a terminal");
  }
  const address = new URL(`${url.replace(/^http/, "ws")}/agents/${agentId}/terminal`);
  const { columns, rows } = stdout;
  address.searchParams.set("cols", String(columns));
  address.searchParams.set("rows", String(rows));
  const socket = openAuthenticatedWebSocket(address.href, token);
  socket.binaryType = "arraybuffer";
  const tell = (message: TerminalClientMessage) => {
    if (socket.readyState === WebSocket.OPEN) {
      socket.send(JSON.stringify(message));
    }
  };
  const type = (data: Buffer) => {
    if (socket.readyState === WebSocket.OPEN) {
      socket.send(new Uint8Array(data));
    }
  };
  const resize = () => tell({ type: "resize", cols: stdout.columns, rows: stdout.rows });
  const ping = setInterval(() => tell({ type: "ping" }), PING_MS);
  process.stderr.write("Starting the sandbox…\n");
  return new Promise((resolve) => {
    let phase: ShellClientPhase = "connecting";
    const finish = (code: number, reason?: string) => {
      if (phase === "finished") {
        return;
      }
      const wasLive = phase === "live";
      phase = "finished";
      clearInterval(ping);
      clearInterval(closing);
      if (wasLive) {
        stdin.setRawMode(false);
        stdin.off("data", type);
        stdin.pause();
        stdout.off("resize", resize);
      }
      if (reason) {
        process.stderr.write(`\r\n${reason}\n`);
      }
      stdout.write("", () => process.stderr.write("", () => resolve(code)));
    };
    const lost = () => finish(1, "The connection was lost.");
    const closing = setInterval(() => {
      if (socket.readyState === WebSocket.CLOSING || socket.readyState === WebSocket.CLOSED) {
        lost();
      }
    }, CHECK_CLOSE_MS);
    socket.addEventListener("message", (event) => {
      if (phase === "finished") {
        return;
      }
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- with binaryType "arraybuffer" a frame is one of these.
      const data = event.data as string | ArrayBuffer;
      if (typeof data !== "string") {
        const bytes = new Uint8Array(data);
        stdout.write(bytes, () => tell({ type: "ack", bytes: bytes.byteLength }));
        return;
      }
      let message;
      try {
        message = parseJsonObject(data);
      } catch {
        finish(1, "Invalid reply from the terminal.");
        socket.close();
        return;
      }
      if (message["type"] === "attached" && phase === "connecting") {
        phase = "attached";
      } else if (message["type"] === "live" && (phase === "connecting" || phase === "attached")) {
        phase = "live";
        if (columns !== stdout.columns || rows !== stdout.rows) {
          resize();
        }
        stdin.setRawMode(true);
        stdin.on("data", type);
        stdin.resume();
        stdout.on("resize", resize);
      } else if (message["type"] === "exit" && typeof message["code"] === "number") {
        finish(message["code"]);
      } else if (message["type"] === "failed") {
        finish(1, String(message["reason"]));
      }
    });
    socket.addEventListener("error", lost);
    socket.addEventListener("close", (event) => {
      if (event.code === TERMINAL_CLOSED.elsewhere) {
        finish(1, "Opened elsewhere.");
      } else {
        lost();
      }
    });
  });
}
