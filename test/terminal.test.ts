import type { JsonObject } from "@earendil-works/pi-durable";
import { Connection, listTerminals, localDaemon } from "@earendil-works/pi-env";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { parseTerminalMessage, SandboxTerminal } from "../src/terminal";
import { expireShell, openShell } from "../src/kept-shell";
import { formatError } from "../src/parse";
import type { ShellDeadline, TerminalSize } from "../src/terminal";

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
    closed: false,
    say: (text: string) => output?.enqueue(encode(text)),
    exit: (code: number) => {
      output?.close();
      exit.resolve(code);
    },
    process: {
      replay: new Array<Uint8Array>(),
      write: (chunk: Uint8Array) => void typed.push(new TextDecoder().decode(chunk)),
      stdout: new ReadableStream<Uint8Array>({
        start: (controller) => {
          output = controller;
        },
      }),
      exitCode: exit.promise,
      close: () => {
        shell.closed = true;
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
  let until: ShellDeadline;
  let expire: () => Promise<void>;
  let resumed: boolean;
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
    until = undefined;
    expire = async () => {};
    resumed = false;
    terminal = new SandboxTerminal({
      kept: { remember: (next) => void (until = next), expire: () => expire() },
      open: (_size, resume) => {
        resumed = resume;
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
    expect(shells[0]?.closed).toBe(false);
    expect(beats).toBe(10);
    second.leave();
    await vi.advanceTimersByTimeAsync(15 * 60_000);
    expect(shells[0]?.closed).toBe(true);
    expect(quiet).toBe(3);
  });

  it("tells a viewer in words that another took the shell, before it closes", async () => {
    const first = await attach();
    const second = await attach();
    expect(first.sent.at(-1)).toBe('{"type":"elsewhere"}');
    expect(first.closed).toBe(4001);
    expect(second.sent.at(-1)).toBe('{"type":"live"}');
    expect(shells.length).toBe(1);
  });

  it("keeps the original deadline across a reset and a failed reconnect", async () => {
    const deadline = Date.now() + 5000;
    const removing = Promise.withResolvers<void>();
    const expired = vi.fn(() => removing.promise);
    expire = expired;
    terminal.recover(deadline);
    await vi.advanceTimersByTimeAsync(4000);
    refuse = "no connection";
    expect((await attach()).closed).toBe(4002);
    expect(resumed).toBe(true);
    expect(until).toBe(deadline);
    expect(expired).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1000);
    expect(expired).toHaveBeenCalledOnce();
    expect(until).toBe(deadline);
    refuse = undefined;
    const next = attach();
    await settle();
    expect(shells).toHaveLength(0);
    removing.resolve();
    expect((await next).sent.at(-1)).toBe('{"type":"live"}');
    expect(resumed).toBe(false);
    expect(until).toBeNull();
  });

  it("gives a viewer cut off by a deploy one grace period, not one per recovery", async () => {
    const expired = vi.fn(async () => {});
    expire = expired;
    terminal.recover(null);
    expect(until).toBe(Date.now() + 15 * 60_000);
    await vi.advanceTimersByTimeAsync(14 * 60_000);
    terminal.recover(until);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(expired).toHaveBeenCalledOnce();
    expect(until).toBeUndefined();
    expect(shells).toHaveLength(0);
  });

  it("does not attach a new viewer to an expired shell still shutting down", async () => {
    const first = await attach();
    const old = shells[0];
    if (old === undefined) {
      throw new Error("No shell");
    }
    old.process.close = () => void (old.closed = true);
    first.leave();
    await vi.advanceTimersByTimeAsync(15 * 60_000);
    expect(old.closed).toBe(true);
    const next = attach();
    await settle();
    old.say("stale");
    old.exit(137);
    const socket = await next;
    await settle();
    expect(socket.closed).toBeUndefined();
    expect(socket.sent).toEqual(['{"type":"attached"}', '{"type":"live"}']);
    expect(shells).toHaveLength(2);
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

  it("pauses output for a slow viewer, and drops one that stopped reading", async () => {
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

const connect = () => new Connection({ command: [localDaemon()] });

it.runIf(process.platform === "linux")(
  "keeps a real PTY, its state and replay across a new daemon and agent object",
  async () => {
    const scope = `shell-test:${crypto.randomUUID()}`;
    const observer = connect();
    const view = (until: ShellDeadline) => {
      const daemon = connect();
      const socket = fakeSocket();
      const terminal = new SandboxTerminal({
        open: (size, resume) =>
          openShell(() => daemon, scope, resume, {
            ...size,
            argv: ["bash", "--norc", "--noprofile"],
            cwd: process.cwd(),
          }),
        kept: {
          remember: (next) => void (until = next),
          expire: () => expireShell(connect(), scope),
        },
        onQuiet: async () => {},
        onInput: () => {},
        keepAlive: async () => {},
      });
      terminal.recover(until);
      return { daemon, socket, terminal, deadline: () => until };
    };
    // agent-default (not a user rule): 2027-01-02 — Vitest's own second was one stall of a shared machine away
    // (issue 53); half the test's minute is left for each wait, and a shell that hangs says what it showed.
    const shown = async (viewer: ReturnType<typeof view>, done: () => boolean) => {
      try {
        await vi.waitUntil(done, { timeout: 25_000 });
      } catch {
        const held = await listTerminals(observer, scope).catch(formatError);
        throw new Error(
          `The shell did not get there: ${JSON.stringify({ phase: viewer.terminal.phase, closed: viewer.socket.closed, held, sent: viewer.socket.sent.join("").slice(-2000) })}`,
        );
      }
    };
    const first = view(undefined);
    let second: ReturnType<typeof view> | undefined;
    try {
      const one = first.terminal.attach(first.socket, { cols: 100, rows: 30 });
      await one.shown;
      one.receive(encode("X=kept$((40+2)); stty size; echo first-$X:$$\r").buffer);
      const [held] = await listTerminals(observer, scope);
      expect(held?.pid).toBeGreaterThan(0);
      const marker = `first-kept42:${held?.pid}`;
      await shown(first, () => first.socket.sent.join("").includes(marker));
      one.leave();
      const deadline = first.deadline();
      expect(deadline).toBeTypeOf("number");
      await first.daemon.close();
      second = view(deadline);
      const { socket, terminal } = second;
      const two = terminal.attach(socket, { cols: 83, rows: 25 });
      await two.shown;
      const replay = socket.sent.join("").split('{"type":"live"}')[0];
      expect(replay).toContain(marker);
      expect(replay).toContain("30 100");
      two.receive(encode("stty size; echo again-$X:$$; exit 3\r").buffer);
      await shown(second, () => socket.closed !== undefined);
      expect(socket.sent.join("")).toContain("25 83");
      expect(socket.sent.join("")).toContain(`again-kept42:${held?.pid}`);
      expect(socket.sent.at(-1)).toBe('{"type":"exit","code":3}');
      expect(second.deadline()).toBeUndefined();
      expect(await listTerminals(observer, scope)).toEqual([]);
    } finally {
      first.terminal.end();
      second?.terminal.end();
      await first.daemon.close();
      await second?.daemon.close();
      await expireShell(observer, scope);
    }
  },
);

function daemon(stall?: string, reattach = false) {
  const closed = vi.fn();
  let connection: Connection | undefined;
  const run = (drain: () => Promise<void>) => {
    connection = new Connection({
      transport: async (token, events) => ({
        close: closed,
        write: (bytes) => {
          const request = Buffer.from(bytes);
          const id = request.readUInt32BE(5);
          const send = (kind: number, message: JsonObject, output = "") => {
            const json = Buffer.from(JSON.stringify(message));
            const payload = Buffer.from(output);
            const header = Buffer.alloc(13);
            header.writeUInt32BE(9 + json.length + payload.length, 0);
            header[4] = kind;
            header.writeUInt32BE(id, 5);
            header.writeUInt32BE(json.length, 9);
            events.data(Buffer.concat([header, json, payload]));
          };
          const op = request.toString("utf8", 13).match(/"op":"(\w+)"/)?.[1];
          if (op === "hello") {
            events.data(encode(`PI-ENV ${token}\n`));
            send(2, { protocol: 1, features: ["keptPty"] });
          } else if (op === undefined || op === stall) {
            send(6, {});
          } else if (op === "ptyList") {
            send(2, { terminals: reattach ? [{ id: "kept", end: 0, exitCode: null }] : [] });
          } else if (op === "pty" || op === "ptyAttach") {
            send(4, { kind: "output", offset: 0 }, "$ ");
            void drain().then(() =>
              send(4, { kind: reattach ? "attached" : "started", pid: 42, kept: "kept" }),
            );
          }
        },
      }),
    });
    return connection;
  };
  return { run, closed, close: () => connection?.close() };
}

describe("daemon handshake", () => {
  const size = { cols: 100, rows: 30, cwd: "/workspace" };

  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it.each([false, true])(
    "reads the next chunk even when output precedes the opening event (reattach %s)",
    async (reattach) => {
      const peer = daemon(undefined, reattach);
      try {
        const pending = openShell(peer.run, "test", reattach, size);
        await settle();
        await expect(Promise.race([pending, Promise.resolve("blocked")])).resolves.toMatchObject({
          replay: [],
        });
        const shell = await pending;
        expect((await shell.stdout.getReader().read()).value).toEqual(encode("$ "));
      } finally {
        await peer.close();
      }
    },
  );

  it.each(["ptyList", "pty", "ptyAttach"])(
    "releases a daemon that pings without answering %s",
    async (op) => {
      const peer = daemon(op, op === "ptyAttach");
      try {
        const pending = openShell(peer.run, "test", true, size).catch((error: unknown) => error);
        await vi.advanceTimersByTimeAsync(120_000);
        expect(peer.closed).toHaveBeenCalledOnce();
        expect(await pending).toBeInstanceOf(Error);
      } finally {
        await peer.close();
      }
    },
  );
});
