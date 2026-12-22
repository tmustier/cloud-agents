import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { parseTerminalMessage, SandboxTerminal } from "../src/terminal";
import type { TerminalSize } from "../src/terminal";

const encode = (text: string) => new TextEncoder().encode(text);

/** The server's end of a socket, recording what it sends. */
function fakeSocket() {
  const socket = {
    sent: new Array<string>(),
    closed: undefined as number | undefined,
    send: (data: string | ArrayBuffer | ArrayBufferView) => {
      socket.sent.push(typeof data === "string" ? data : `«${new TextDecoder().decode(data)}»`);
    },
    close: (code?: number) => {
      socket.closed ??= code;
    },
  };
  return socket;
}

const settle = () => vi.advanceTimersByTimeAsync(0);

function fakeShell() {
  let output: ReadableStreamDefaultController<Uint8Array> | undefined;
  const exit = Promise.withResolvers<number>();
  const typed: Array<string> = [];
  const sizes: Array<string> = [];
  const shell = {
    typed,
    sizes,
    signals: [] as Array<number | undefined>,
    say: (text: string) => output?.enqueue(encode(text)),
    exit: (code: number) => {
      output?.close();
      exit.resolve(code);
    },
    process: {
      stdin: new WritableStream<Uint8Array>({
        write: (chunk) => void typed.push(new TextDecoder().decode(chunk)),
      }),
      stdout: new ReadableStream<Uint8Array>({
        start: (controller) => {
          output = controller;
        },
      }),
      exitCode: exit.promise,
      kill: (signal?: number) => {
        shell.signals.push(signal);
        shell.exit(129);
      },
      resize: (cols: number, rows: number) => void sizes.push(`${cols}x${rows}`),
    },
  };
  return shell;
}

describe("sandbox terminal", () => {
  const size: TerminalSize = { cols: 80, rows: 24 };
  let shells: Array<ReturnType<typeof fakeShell>> = [];
  let quiet = 0;
  let inputs = 0;
  let beats = 0;
  let refuse: string | undefined;
  let terminal: SandboxTerminal;
  const attach = async () => {
    const socket = fakeSocket();
    const { shown, receive, leave } = terminal.attach(socket, size);
    await shown;
    await settle();
    return Object.assign(socket, {
      leave,
      say: (data: string | Uint8Array) =>
        receive(typeof data === "string" ? data : data.slice().buffer),
    });
  };

  beforeEach(() => {
    vi.useFakeTimers();
    shells = [];
    quiet = 0;
    inputs = 0;
    beats = 0;
    refuse = undefined;
    terminal = new SandboxTerminal({
      open: () => {
        if (refuse !== undefined) {
          return Promise.reject(new Error(refuse));
        }
        const shell = fakeShell();
        shells.push(shell);
        return Promise.resolve(shell.process);
      },
      onInput: () => {
        inputs++;
      },
      onQuiet: () => {
        quiet++;
        return Promise.resolve();
      },
      keepAlive: () => {
        beats++;
        return Promise.resolve();
      },
    });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("carries output, input and sizes, and reports the exit", async () => {
    const socket = await attach();
    shells[0]?.say("$ ");
    socket.say(encode("ls\r"));
    socket.say('{"type":"resize","cols":100,"rows":30}');
    socket.say('{"type":"ping"}');
    await settle();
    expect(socket.sent).toEqual([
      '{"type":"attached"}',
      '{"type":"live"}',
      '{"type":"pong"}',
      "«$ »",
    ]);
    expect(shells[0]?.typed).toEqual(["ls\r"]);
    expect(shells[0]?.sizes).toEqual(["80x24", "100x30"]);
    expect(inputs).toBe(1);
    shells[0]?.exit(3);
    await settle();
    expect(socket.sent.at(-1)).toBe('{"type":"exit","code":3}');
    expect(socket.closed).toBe(4000);
    expect(quiet).toBe(1);
    await attach();
    expect(shells.length).toBe(2);
  });

  it("keeps the shell for a viewer that comes back, and shows what it missed", async () => {
    const first = await attach();
    shells[0]?.say("one ");
    await settle();
    first.leave();
    shells[0]?.say("two ");
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    expect(quiet).toBe(1);
    expect(beats).toBe(10);
    const second = await attach();
    expect(second.sent).toEqual(['{"type":"attached"}', "«one »", "«two »", '{"type":"live"}']);
    await vi.advanceTimersByTimeAsync(60 * 60_000);
    expect(shells[0]?.signals).toEqual([]);
    expect(beats).toBe(10);
    second.leave();
    await vi.advanceTimersByTimeAsync(15 * 60_000);
    expect(shells[0]?.signals).toEqual([1]);
    expect(quiet).toBe(3);
  });

  it("moves to the newest viewer", async () => {
    const first = await attach();
    const second = await attach();
    expect(first.closed).toBe(4001);
    first.say(encode("late"));
    first.leave();
    shells[0]?.say("x");
    await settle();
    expect(shells.length).toBe(1);
    expect(shells[0]?.typed).toEqual([]);
    expect(first.sent).not.toContain("«x»");
    expect(second.sent.at(-1)).toBe("«x»");
    expect(quiet).toBe(0);
  });

  it("makes the program wait for a slow viewer, and drops one that stopped reading", async () => {
    const socket = await attach();
    const chunk = "x".repeat(400 * 1024);
    for (let index = 0; index < 4; index++) {
      shells[0]?.say(chunk);
    }
    await settle();
    expect(socket.sent.length).toBe(2 + 2);
    socket.say(`{"type":"ack","bytes":${chunk.length * 2}}`);
    await settle();
    expect(socket.sent.length).toBe(2 + 4);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(socket.closed).toBe(1013);
    const next = await attach();
    expect(next.sent.length).toBe(3);
  });

  it("says why a shell could not start, and tries again for the next viewer", async () => {
    refuse = "no container";
    const socket = await attach();
    expect(socket.sent).toEqual(['{"type":"failed","reason":"no container"}']);
    expect(socket.closed).toBe(4002);
    refuse = undefined;
    expect((await attach()).sent.at(-1)).toBe('{"type":"live"}');
  });

  it("ignores messages it does not know", () => {
    expect(parseTerminalMessage("nope")).toBeUndefined();
    expect(parseTerminalMessage('{"type":"resize","cols":0,"rows":5}')).toBeUndefined();
    expect(parseTerminalMessage('{"type":"ack","bytes":-1}')).toBeUndefined();
  });
});
