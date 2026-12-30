import { setImmediate } from "node:timers/promises";
import { expect, it } from "vite-plus/test";
import { FRAME_BYTES, NetworkStream, WINDOW } from "../src/network.ts";
import { RunnerNetwork } from "../src/runner-network.ts";
import { decodeRunnerDataFrame, parseRunnerControlMessage } from "../src/runner-protocol.ts";
import { fc } from "./property.ts";

function socket(send: (data: string | Uint8Array) => void) {
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- Workers WebSocket stand-in.
  return Object.assign(new EventTarget(), {
    send,
    readyState: WebSocket.OPEN,
    close() {},
  }) as WebSocket;
}

const payload = fc.uint8Array({ minLength: 1 });
it("draining bursts of queued HTTP frames gives every credit back for the next burst", async () => {
  await fc.assert(
    fc.asyncProperty(
      fc.array(fc.array(payload, { minLength: 1, maxLength: WINDOW }), { minLength: 1 }),
      async (bursts) => {
        let credits = 0;
        const ws = socket((data) => {
          if (typeof data === "string" && parseRunnerControlMessage(data)?.type === "credit") {
            credits++;
          }
        });
        const stream = new NetworkStream(ws, "net:test", () => {});
        const reader = stream.body.getReader();
        let received = 0;
        for (const burst of bursts) {
          for (const bytes of burst) {
            stream.receive(bytes);
          }
          for (const bytes of burst) {
            expect((await reader.read()).value).toEqual(bytes);
          }
          received += burst.length;
          expect(credits).toBe(received);
        }
        stream.receive(new Uint8Array());
        expect((await reader.read()).done).toBe(true);
      },
    ),
  );
});

it("HTTP uploads stop at the credit window and resume byte for byte or unblock on disconnect", async () => {
  await fc.assert(
    fc.asyncProperty(
      fc.array(payload, { minLength: WINDOW + 1, maxLength: WINDOW * 2 }),
      fc.nat(WINDOW),
      fc.boolean(),
      async (parts, extra, disconnect) => {
        const sent: Array<Uint8Array> = [];
        const stream = new NetworkStream(
          socket((data) => {
            if (typeof data !== "string") {
              const frame = decodeRunnerDataFrame(data);
              if (frame?.sessionId === "net:test") {
                sent.push(frame.payload);
              }
            }
          }),
          "net:test",
          () => {},
        );
        const chunks = parts.map((p, i) => (i === 0 ? Buffer.alloc(FRAME_BYTES + 1, p) : p));
        const upload = (async () => {
          for (const part of chunks) {
            await stream.write(part);
          }
          stream.end();
        })();
        const settled = Promise.allSettled([upload]);
        const count = chunks.length + 1;
        const limit = disconnect ? Math.min(count - 1, WINDOW + extra) : count;
        await setImmediate();
        for (let i = WINDOW; i < limit; i++) {
          expect(sent).toHaveLength(i);
          stream.credit();
          await setImmediate();
        }
        if (disconnect) {
          stream.close();
        }
        expect((await settled)[0]?.status).toBe(disconnect ? "rejected" : "fulfilled");
        expect(sent).toHaveLength(limit + Number(!disconnect));
        expect(sent.every((frame) => frame.length <= FRAME_BYTES)).toBe(true);
        if (!disconnect) {
          expect(sent.at(-1)?.length).toBe(0);
        }
        expect(Buffer.concat(sent).equals(Buffer.concat(chunks.slice(0, limit - 1)))).toBe(true);
      },
    ),
  );
});

const move = fc.constantFrom(
  "up",
  "down",
  "up",
  "down",
  "up credit",
  "down credit",
  "close other",
  "close mine",
  "disconnect",
);
const burst = fc
  .tuple(fc.constantFrom("up", "down"), fc.constantFrom(0, WINDOW - 1, WINDOW, WINDOW + 1), payload)
  .map(([direction, length, bytes]) => Array.from({ length }, () => [direction, bytes] as const));
type Transfer = ["up" | "down", Uint8Array];

it("CONNECT balances independent upload and download credits and logs only bytes forwarded before shutdown", async () => {
  await fc.assert(
    fc.property(burst, fc.array(fc.tuple(move, payload)), (initial, moves) => {
      const relay = new RunnerNetwork();
      let id = "";
      const forwarded: Array<Transfer> = [];
      const daemon = socket((data) => {
        if (typeof data === "string") {
          const ctrl = parseRunnerControlMessage(data);
          if (ctrl?.type === "connect") {
            id = ctrl.id;
          }
        } else {
          const frame = decodeRunnerDataFrame(data);
          if (frame?.sessionId === id) {
            forwarded.push(["up", frame.payload]);
          }
        }
      });
      const browser = socket((data) => {
        if (typeof data !== "string") {
          forwarded.push(["down", data]);
        }
      });
      const logs: Array<[number, number]> = [];
      relay.tunnel(daemon, browser, "mine", "example.com:443", (status, bytes) =>
        logs.push([status, bytes]),
      );
      relay.control({ type: "response", id, status: 200, headers: [] });
      const expected: Array<Transfer> = [];
      let closed = false;
      let up = 0,
        down = 0;
      for (const [event, bytes] of [...initial, ...moves]) {
        switch (event) {
          case "up":
            browser.dispatchEvent(new MessageEvent("message", { data: bytes.slice().buffer }));
            up++;
            break;
          case "down":
            relay.data(id, bytes);
            down++;
            break;
          case "up credit":
            relay.control({ type: "credit", id });
            up--;
            break;
          case "down credit":
            browser.dispatchEvent(new MessageEvent("message", { data: "credit" }));
            down--;
            break;
          case "close other":
            relay.closeTunnels("other");
            break;
          case "close mine":
            relay.closeTunnels("mine");
            closed = true;
            break;
          case "disconnect":
            relay.disconnect();
            closed = true;
            break;
        }
        closed ||= Math.min(up, down) < 0 || Math.max(up, down) > WINDOW;
        if (!closed && (event === "up" || event === "down")) {
          expected.push([event, bytes]);
        }
        expect(logs.length).toBe(Number(closed));
      }
      relay.disconnect();
      expect(forwarded).toEqual(expected);
      expect(logs).toEqual([[200, Buffer.concat(expected.map(([, bytes]) => bytes)).length]]);
    }),
  );
});
