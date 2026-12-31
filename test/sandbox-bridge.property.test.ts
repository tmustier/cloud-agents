import { expect, it } from "vite-plus/test";
import { isJsonObject } from "../src/parse.ts";
import { encodeRunnerDataFrame } from "../src/runner-protocol.ts";
import { arrive, bridge, hello } from "./runner-bridge-fixture.ts";
import { fc } from "./property.ts";

const action = fc.record({
  event: fc.constantFrom(
    "reconnect",
    "wake",
    "hello",
    "ready",
    "upload",
    "download",
    "old close",
    "old error",
  ),
  age: fc.nat(3),
  session: fc.constantFrom("a", "b"),
  bytes: fc.uint8Array(),
});

const isCheck = (message: unknown) =>
  isJsonObject(message) &&
  typeof message["sessionId"] === "string" &&
  message["sessionId"].startsWith("check:");

it("reusing the same session names across reconnects and wakes never mixes epochs or repeats an open", async () => {
  await fc.assert(
    fc.asyncProperty(fc.array(action, { minLength: 3, maxLength: 40 }), async (actions) => {
      const { upgrade, wake } = bridge();
      let runner = wake();
      async function connect() {
        const daemon = await upgrade();
        await arrive(runner, daemon);
        const session = async (id: string) => ({
          socket: await upgrade(id),
          opened: false,
          received: new Array<Uint8Array>(),
        });
        return {
          daemon,
          sent: new Array<unknown>(),
          a: await session("a"),
          b: await session("b"),
        };
      }
      let current = await connect();
      const epochs = [current];
      for (const { event, age, session, bytes } of actions) {
        const source = epochs.at(-1 - age) ?? current;
        const agent = source[session];
        const live = source === current;
        switch (event) {
          case "reconnect":
            current = await connect();
            epochs.push(current);
            break;
          case "wake":
            runner = wake();
            break;
          case "hello":
            await source.daemon.message(runner, hello);
            break;
          case "ready":
          case "upload":
            await agent.socket.message(runner, "ready");
            if (live && !agent.opened) {
              agent.opened = true;
              current.sent.push({ type: "open", sessionId: session, token: "token" });
            }
            if (event === "upload") {
              await agent.socket.message(runner, bytes.slice().buffer);
              if (live) {
                current.sent.push(encodeRunnerDataFrame(session, bytes));
              }
            }
            break;
          case "download":
            await source.daemon.message(
              runner,
              encodeRunnerDataFrame(session, bytes).slice().buffer,
            );
            if (live) {
              agent.received.push(bytes);
            }
            break;
          default:
            if (!live) {
              const end = event === "old close" ? "close" : "error";
              await source.daemon.end(runner, end);
              await agent.socket.end(runner, end);
            }
        }
        expect(runner.isOnline()).toBe(true);
        expect(runner.sharesNetwork(true)).toBe(true);
      }
      for (const epoch of epochs) {
        expect(epoch.daemon.sent.filter((message) => !isCheck(message))).toEqual(epoch.sent);
        for (const { socket, received } of [epoch.a, epoch.b]) {
          expect(socket.sent).toEqual(received);
          expect(socket.readyState === WebSocket.OPEN).toBe(epoch === current);
        }
      }
    }),
  );
});
