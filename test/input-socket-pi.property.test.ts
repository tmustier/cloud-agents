import { expect, it } from "vite-plus/test";
import { binaryCodec } from "@earendil-works/pi-roam/v1";
import type { Harness } from "@earendil-works/pi-durable";
import { connectSession } from "../src/pi-session/session-host";
import { PiConnections } from "../src/pi-session/connections";
import { fc } from "./property";

class Socket extends EventTarget<WebSocketEventMap> {
  readyState = 1;
  binaryType = "blob";
  sent: Array<Uint8Array<ArrayBuffer>> = [];
  send(data: Uint8Array) {
    this.sent.push(data.slice());
  }
  receive(data: Uint8Array | string) {
    this.dispatchEvent(
      new MessageEvent("message", { data: typeof data === "string" ? data : data.slice().buffer }),
    );
  }
  close() {
    this.readyState = 3;
    this.dispatchEvent(new Event("close"));
  }
}
const ping = binaryCodec.encode({ kind: "ping" });
const invalid = fc.oneof(
  fc.string(),
  fc.uint8Array().map((rest) => Uint8Array.of(255, ...rest)),
);
const unsubscribe = () => () => {};

it("Pi accepts a complete greeting once, answers heartbeats, and closes on bad or out-of-order frames without starting work", async () => {
  await fc.assert(
    fc.asyncProperty(
      fc.boolean(),
      fc.array(fc.boolean()),
      invalid,
      fc.constantFrom("hello", "truncated", "invalid"),
      fc.nat(),
      async (greeted, beats, junk, failure, cut) => {
        const socket = new Socket();
        const changes: Array<string> = [];
        const host = await connectSession("d60f6192-39a2-43a8-9233-c61326c3d289", socket, {
          // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- Only wake is read while the Pi host starts.
          durable: { wake: () => ({ active: false }) } as Harness,
          idleMs: 60_000,
          hasProvider: async () => false,
          model: () => undefined,
          env: () => {
            throw new Error("unexpected execution");
          },
          withImageData: async (entry) => entry,
          onMessage: (text) => {
            changes.push(text);
          },
          choice: {
            elsewhere: () => undefined,
            inPi: () => undefined,
            fromPi: async (c) => {
              changes.push(c.model);
            },
            onElsewhere: unsubscribe,
          },
          onWake: unsubscribe,
          onError: (what) => {
            if (what !== "pi session") {
              changes.push(what);
            }
          },
        });
        try {
          const [hello] = socket.sent;
          if (!hello || binaryCodec.decode(hello).kind !== "hello") {
            throw new Error("Pi did not greet its peer");
          }
          if (greeted) {
            socket.receive(hello);
            for (const send of beats) {
              socket.receive(send ? ping : binaryCodec.encode({ kind: "pong" }));
            }
            expect(socket.sent.filter((f) => binaryCodec.decode(f).kind === "pong")).toHaveLength(
              beats.filter(Boolean).length,
            );
          }
          expect(socket.readyState).toBe(1);
          const before = socket.sent.length;
          socket.receive(
            failure === "hello"
              ? greeted
                ? hello
                : ping
              : failure === "truncated"
                ? hello.subarray(0, cut % hello.length)
                : junk,
          );
          socket.receive(hello);
          socket.receive(ping);
          expect(socket.readyState).toBe(3);
          expect(socket.sent).toHaveLength(before);
          expect(changes).toEqual([]);
        } finally {
          await host.close();
        }
      },
    ),
  );
});

it("each Pi connection retires once, even if replaced while opening or cut off before it is ready", async () => {
  await fc.assert(
    fc.asyncProperty(
      fc.array(
        fc.record({
          wait: fc.boolean(),
          exit: fc.constantFrom("stay", "error", "close"),
          slow: fc.boolean(),
        }),
        { minLength: 1 },
      ),
      async (steps) => {
        const links = new PiConnections();
        const tasks: Array<Promise<void>> = [];
        const sockets: Array<Socket> = [];
        const retired: Array<number> = [];
        const live = new Set<number>();
        let peak = 0;
        for (const [i, step] of steps.entries()) {
          const socket = new Socket();
          sockets.push(socket);
          const opened = links.replace(
            socket,
            async () => {
              live.add(i);
              peak = Math.max(peak, live.size);
              if (step.slow) {
                await Promise.resolve();
              }
              return {
                close: async () => {
                  await Promise.resolve();
                  live.delete(i);
                  retired.push(i);
                },
              };
            },
            (work) => {
              tasks.push(work);
            },
          );
          tasks.push(opened);
          if (step.wait) {
            await opened;
          }
          if (step.exit !== "stay") {
            socket.dispatchEvent(new Event(step.exit));
          }
        }
        await Promise.all(tasks);
        expect(peak).toBe(1);
        expect([...live]).toEqual(steps.at(-1)?.exit === "stay" ? [steps.length - 1] : []);
        for (const socket of sockets) {
          socket.close();
        }
        await Promise.all(tasks);
        expect(retired).toEqual(steps.map((_, i) => i));
      },
    ),
  );
});
