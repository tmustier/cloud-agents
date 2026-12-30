import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import { TERMINAL_CLOSED } from "../src/terminal.ts";
import { ShellLink } from "../web/terminal/shell-link.ts";
import type { LinkState } from "../web/terminal/shell-link.ts";

class Socket extends EventTarget {
  readyState = 1;
  binaryType: "arraybuffer" | "blob" = "blob";
  readonly sent: Array<unknown> = [];
  send(data: unknown) {
    this.sent.push(data);
  }
  close() {
    this.readyState = 3;
  }
  hear(data: unknown) {
    this.dispatchEvent(new MessageEvent("message", { data }));
  }
  end(code: number) {
    this.dispatchEvent(Object.assign(new Event("close"), { code }));
  }
}

let sockets: Array<Socket> = [];
let states: Array<LinkState> = [];
let shown = "";
let size = { cols: 80, rows: 24 };
let link: ShellLink | undefined;

const last = () => {
  const socket = sockets.at(-1);
  if (socket === undefined) {
    throw new Error("Nothing was connected");
  }
  return socket;
};
const goLive = () => {
  last().hear('{"type":"attached"}');
  last().hear(new TextEncoder().encode("$ ").buffer);
  last().hear('{"type":"live"}');
};

beforeEach(() => {
  vi.useFakeTimers();
  sockets = [];
  states = [];
  shown = "";
  size = { cols: 80, rows: 24 };
  link = new ShellLink(
    () => {
      const socket = new Socket();
      sockets.push(socket);
      return socket;
    },
    () => size,
    {
      attached: () => {
        shown = "";
      },
      bytes: (bytes) => {
        shown += new TextDecoder().decode(bytes);
      },
      state: (state) => states.push(state),
    },
  );
});

afterEach(() => {
  link?.close();
  vi.useRealTimers();
});

test("types once the shell is live, says what it showed, and tells it a size that changed meanwhile", () => {
  link?.type("too early");
  size = { cols: 50, rows: 20 };
  goLive();
  expect(shown).toBe("$ ");
  expect(last().sent).toEqual([
    '{"type":"ack","bytes":2}',
    '{"type":"resize","cols":50,"rows":20}',
  ]);
  link?.type("ls\r");
  expect(last().sent.at(-1)).toEqual(new TextEncoder().encode("ls\r"));
});

test("a connection that breaks is made again, and starts from an empty screen", () => {
  goLive();
  last().end(1006);
  expect(states.at(-1)).toEqual({ kind: "connecting", tries: 1 });
  vi.advanceTimersByTime(500);
  expect(sockets).toHaveLength(2);
  goLive();
  expect(shown).toBe("$ ");
  expect(states.at(-1)).toEqual({ kind: "live" });
});

test("counts what was refused, so that its reader can be told, until it is live again", () => {
  for (const wait of [500, 1000, 2000, 5000, 5000]) {
    last().end(1006);
    vi.advanceTimersByTime(wait);
  }
  expect(sockets).toHaveLength(6);
  expect(states.at(-1)).toEqual({ kind: "connecting", tries: 5 });
  goLive();
  last().end(1006);
  expect(states.at(-1)).toEqual({ kind: "connecting", tries: 1 });
});

test("a socket that died while the phone slept is found out", () => {
  goLive();
  link?.check();
  last().hear('{"type":"pong"}');
  vi.advanceTimersByTime(10_000);
  expect(sockets).toHaveLength(1);
  link?.check();
  vi.advanceTimersByTime(5000);
  expect(sockets).toHaveLength(2);
});

test("one that was ended stays so until its reader asks", () => {
  goLive();
  last().hear('{"type":"elsewhere"}');
  last().end(1006);
  vi.advanceTimersByTime(60_000);
  expect(sockets).toHaveLength(1);
  expect(states.at(-1)).toEqual({ kind: "elsewhere" });
});

test("says why there is no shell", () => {
  last().hear('{"type":"failed","reason":"No machine is free"}');
  last().end(TERMINAL_CLOSED.failed);
  expect(states.at(-1)).toEqual({ kind: "failed", reason: "No machine is free" });
});
