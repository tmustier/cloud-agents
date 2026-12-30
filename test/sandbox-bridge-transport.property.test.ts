import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { expect, it, vi } from "vite-plus/test";
import { RunnerTarget } from "../src/runner-env.ts";
import { fc } from "./property.ts";

type Upgrade = { status: number; webSocket: EventTarget };
const fetchSession = vi.hoisted(() => vi.fn<(request: Request) => Promise<Upgrade>>());
vi.mock("cloudflare:workers", () => ({
  exports: { Runner: { getByName: () => ({ fetch: fetchSession }) } },
}));

function upgrade() {
  const arrived = Promise.withResolvers<void>();
  const reply = Promise.withResolvers<Upgrade>();
  const sent = new Array<string | Uint8Array>();
  const close = vi.fn();
  const webSocket = Object.assign(new EventTarget(), {
    accept() {},
    close,
    send(data: string | Uint8Array) {
      sent.push(data);
      if (data === "ready") {
        webSocket.dispatchEvent(new Event("error"));
      }
    },
  });
  fetchSession.mockImplementationOnce(() => {
    arrived.resolve();
    return reply.promise;
  });
  return {
    arrived: arrived.promise,
    accept: () => reply.resolve({ status: 101, webSocket }),
    opens: () => sent.filter((data) => data === "ready").length,
    close,
  };
}

it("only the current runner upgrade can start pi-env, even when older upgrades finish late, and a failed open can retry", async () => {
  await fc.assert(
    fc.asyncProperty(
      fc.array(fc.integer(), { minLength: 2 }),
      fc.boolean(),
      async (order, stopLast) => {
        fetchSession.mockClear();
        const target = new RunnerTarget({ runnerId: "mac", loadOwner: async () => "ada" });
        async function begin() {
          const socket = upgrade();
          const call = target.env().joinPath(["tmp", "file"], BACKGROUND_CONTEXT);
          await socket.arrived;
          return { socket, call };
        }
        const attempts = [];
        for (const priority of order) {
          await target.stop();
          attempts.push({ priority, ...(await begin()) });
        }
        if (stopLast) {
          await target.stop();
        }
        const live = stopLast ? undefined : attempts.at(-1);
        for (const attempt of attempts.toSorted((a, b) => a.priority - b.priority)) {
          attempt.socket.accept();
          expect((await attempt.call).ok).toBe(false);
          expect(attempt.socket.opens()).toBe(Number(attempt === live));
          expect(attempt.socket.close).toHaveBeenCalledOnce();
        }
        const retry = await begin();
        retry.socket.accept();
        expect((await retry.call).ok).toBe(false);
        expect(retry.socket.opens()).toBe(1);
        await target.stop();
      },
    ),
  );
});
