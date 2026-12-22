import { isJsonObject } from "../src/parse.ts";
import { TERMINAL_CLOSED } from "../src/terminal.ts";
import type { TerminalClientMessage } from "../src/terminal.ts";
import { openAuthenticatedWebSocket } from "./runner.ts";

const PING_MS = 20_000;

/** Joins this terminal to the shell in an agent's sandbox, and resolves with the exit code to end with. */
export function runShell(url: string, token: string, agentId: string): Promise<number> {
  const { stdin, stdout } = process;
  if (!stdin.isTTY || !stdout.isTTY) {
    throw new Error("shell needs a terminal");
  }
  const address = new URL(`${url.replace(/^http/, "ws")}/agents/${agentId}/terminal`);
  address.searchParams.set("cols", String(stdout.columns));
  address.searchParams.set("rows", String(stdout.rows));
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
  let code = 1;
  let reason = "";
  process.stderr.write("Starting the sandbox…\n");
  return new Promise((resolve) => {
    socket.addEventListener("message", (event) => {
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- with binaryType "arraybuffer" a frame is one of these.
      const data = event.data as string | ArrayBuffer;
      if (typeof data !== "string") {
        const bytes = new Uint8Array(data);
        stdout.write(bytes, () => tell({ type: "ack", bytes: bytes.byteLength }));
        return;
      }
      const message: unknown = JSON.parse(data);
      if (!isJsonObject(message)) {
        return;
      }
      if (message["type"] === "live") {
        stdin.setRawMode(true);
        stdin.on("data", type);
        stdin.resume();
        stdout.on("resize", resize);
      } else if (message["type"] === "exit" && typeof message["code"] === "number") {
        code = message["code"];
      } else if (message["type"] === "failed") {
        reason = String(message["reason"]);
      }
    });
    socket.addEventListener("close", (event) => {
      clearInterval(ping);
      stdin.setRawMode(false);
      stdin.off("data", type);
      stdin.pause();
      stdout.off("resize", resize);
      if (event.code !== TERMINAL_CLOSED.exited) {
        const elsewhere = event.code === TERMINAL_CLOSED.elsewhere;
        process.stderr.write(
          `\r\n${elsewhere ? "Opened elsewhere." : reason || "The connection was lost."}\n`,
        );
      }
      resolve(code);
    });
  });
}
