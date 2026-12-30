import { expect, it } from "vite-plus/test";
import { joinSockets } from "../src/join-sockets";
import { relayDaemon } from "../src/machine";
import { SandboxTerminal } from "../src/terminal";
import { fc } from "./property";

const tick = () =>
  new Promise<void>((resolve) => {
    setImmediate(resolve);
  });
const bytes = fc.uint8Array().map((u) => u.slice().buffer);

it("a daemon drains early input in order, stops once, and releases pending stdout on departure", async () => {
  await fc.assert(
    fc.asyncProperty(
      fc.array(bytes),
      fc.array(bytes),
      fc.array(bytes),
      fc.boolean(),
      fc.boolean(),
      async (early, live, late, leaveEarly, stall) => {
        const writes: Array<Uint8Array> = [];
        const wake = Promise.withResolvers<void>();
        let stops = 0;
        const relay = relayDaemon({ send: () => {}, close: () => {} }, async () => {
          await wake.promise;
          return {
            stdin: new WritableStream<Uint8Array>({
              write(data) {
                writes.push(data);
              },
            }),
            stdout: new ReadableStream<Uint8Array>({
              start(c) {
                if (stall) {
                  c.enqueue(large);
                }
              },
            }),
            kill() {
              stops++;
            },
          };
        });
        for (const data of early) {
          relay.receive(data);
        }
        if (leaveEarly) {
          relay.leave();
        }
        wake.resolve();
        await tick();
        for (const data of live) {
          relay.receive(data);
        }
        await tick();
        relay.leave();
        for (const data of late) {
          relay.receive(data);
        }
        relay.leave();
        await tick();
        expect(await Promise.race([relay.ended, Promise.resolve("still waiting")])).toBeUndefined();
        expect(stops).toBe(1);
        expect(writes).toEqual(
          leaveEarly ? [] : [...early, ...live].map((data) => new Uint8Array(data)),
        );
      },
    ),
  );
});

const large = new Uint8Array(4 * 1024 * 1024 + 1);
const ack = (n: string) => `{"type":"ack","bytes":${n}}`;
const overclaim = fc.integer({ min: large.length + 1, max: Number.MAX_SAFE_INTEGER });

it("neither terminal nor Pi daemon resumes on bogus acknowledgements or credits from a previous viewer", async () => {
  await fc.assert(
    fc.asyncProperty(
      overclaim,
      fc.array(fc.string()),
      fc.integer({ min: 1, max: large.length }),
      async (over, noise, taken) => {
        let terminalChunks = 0;
        let daemonChunks = 0;
        const live = Promise.withResolvers<void>();
        const output = () =>
          new ReadableStream<Uint8Array>({
            async start(c) {
              await live.promise;
              c.enqueue(large);
              c.enqueue(Uint8Array.of(1));
              c.close();
            },
          });
        const terminal = new SandboxTerminal({
          open: async () => ({
            replay: [],
            stdout: output(),
            exitCode: Promise.resolve(0),
            write: () => {},
            resize: () => {},
            close: () => {},
          }),
          kept: { remember: () => {}, expire: async () => {} },
          onQuiet: async () => {},
          onInput: () => {},
          keepAlive: async () => {},
        });
        const size = { cols: 80, rows: 24 };
        const old = terminal.attach({ send: () => {}, close: () => {} }, size);
        const viewer = terminal.attach(
          {
            send: (data) => {
              if (typeof data !== "string") {
                terminalChunks++;
              }
            },
            close: () => {},
          },
          size,
        );
        const daemon = relayDaemon(
          {
            send: () => {
              daemonChunks++;
            },
            close: () => {},
          },
          async () => ({ stdin: new WritableStream(), stdout: output(), kill: () => {} }),
        );
        try {
          await Promise.all([old.shown, viewer.shown]);
          live.resolve();
          await tick();
          expect([terminalChunks, daemonChunks]).toEqual([1, 1]);
          old.receive(ack(String(large.length)));
          old.leave();
          for (const n of [...noise.map((s) => `_${s}`), String(over), "1e999", "1.5"]) {
            viewer.receive(ack(n));
            daemon.receive(n);
          }
          await tick();
          expect([terminalChunks, daemonChunks]).toEqual([1, 1]);
          viewer.receive(ack(String(taken)));
          daemon.receive(String(taken));
          await tick();
          expect([terminalChunks, daemonChunks]).toEqual([
            large.length - taken <= 512 * 1024 ? 2 : 1,
            2,
          ]);
          viewer.receive(ack(String(large.length - taken)));
          await tick();
          expect(terminalChunks).toBe(2);
        } finally {
          viewer.leave();
          terminal.end();
          daemon.leave();
        }
      },
    ),
  );
});

class Peer extends EventTarget<WebSocketEventMap> {
  readyState: number = WebSocket.OPEN;
  binaryType = "blob";
  sent: Array<string | ArrayBuffer> = [];
  closes: Array<number> = [];
  accept() {}
  send(data: string | ArrayBuffer) {
    this.sent.push(data);
  }
  close(code: number) {
    this.closes.push(code);
    this.readyState = WebSocket.CLOSING;
  }
}
function fakeSocket(parts: unknown) {
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- Stand-in for the Worker's socket pair.
  return parts as WebSocket;
}
const frame = fc.tuple(fc.boolean(), fc.oneof(fc.string(), bytes));
const code = fc.oneof(
  fc.integer({ min: 0, max: 65_535 }),
  fc.constantFrom(0, 1000, 1004, 1005, 1006, 1015, 4000),
);
it("paired sockets pass ordered frames in both directions until the first close or error, filtering only client input", async () => {
  await fc.assert(
    fc.asyncProperty(
      fc.array(frame),
      fc.array(frame),
      code,
      fc.boolean(),
      fc.boolean(),
      async (before, after, status, fromClient, error) => {
        const client = new Peer();
        const upstream = new Peer();
        const joined = joinSockets(fakeSocket(client), fakeSocket(upstream), (data) =>
          typeof data === "string" ? undefined : data,
        );
        const deliver = ([toServer, data]: [boolean, string | ArrayBuffer]) =>
          (toServer ? client : upstream).dispatchEvent(new MessageEvent("message", { data }));
        before.forEach(deliver);
        const [from, to] = fromClient ? [client, upstream] : [upstream, client];
        if (error) {
          from.dispatchEvent(new Event("error"));
        } else {
          from.readyState = WebSocket.CLOSED;
          from.dispatchEvent(new CloseEvent("close", { code: status }));
        }
        expect(await Promise.race([joined, Promise.resolve("pending")])).toBeUndefined();
        after.forEach(deliver);
        to.dispatchEvent(new Event("error"));
        expect(client.sent).toEqual(before.filter(([out]) => !out).map(([, v]) => v));
        expect(upstream.sent).toEqual(
          before.filter(([out, v]) => out && typeof v !== "string").map(([, v]) => v),
        );
        const usable =
          status >= 1000 && status <= 4999 && ![1004, 1005, 1006, 1015].includes(status);
        expect(to.closes).toEqual([!error && usable ? status : 1011]);
        expect(from.closes).toEqual(error ? [1011] : []);
      },
    ),
  );
});
