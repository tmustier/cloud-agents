import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import {
  GuestNetwork,
  guestRelay,
  KeptGuestNetwork,
  relayName,
  spread,
} from "../src/guest-network";
import { fake } from "./sandbox-fixture";

function tunnel() {
  const cancel = vi.fn();
  const controller = Promise.withResolvers<ReadableStreamDefaultController<Uint8Array>>();
  const response = new Response(
    new ReadableStream<Uint8Array>({ start: controller.resolve, cancel }),
  );
  return { response, controller: controller.promise, cancel };
}

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

it.each(["error", "eof"])(
  "reconnects a lost tunnel (%s) without another tool and shares recovery with new callers",
  async (kind) => {
    const first = tunnel();
    const next = tunnel();
    const connect = vi
      .fn(async (_id: string) => next.response)
      .mockResolvedValueOnce(first.response)
      .mockRejectedValueOnce(new Error("provider offline"));
    const network = new GuestNetwork(connect);
    await network.ensure("a");
    const signal = network.failure;
    const stream = await first.controller;
    stream.enqueue(Uint8Array.of(1));
    await vi.advanceTimersByTimeAsync(10);
    expect(connect).toHaveBeenCalledTimes(1);
    if (kind === "error") {
      stream.error(new Error("lost RPC"));
    } else {
      stream.close();
    }
    await vi.advanceTimersByTimeAsync(10);
    expect(connect).toHaveBeenCalledTimes(2);
    const callers = Promise.all([network.ensure("a"), network.ensure("a")]);
    await vi.advanceTimersByTimeAsync(1000);
    await callers;
    expect(connect.mock.calls).toEqual([["a"], ["a"], ["a"]]);
    expect(network.failure).toBe(signal);
    expect(signal?.aborted).toBe(false);
    await network.disconnect();
    expect(next.cancel).toHaveBeenCalledOnce();
    await vi.runAllTimersAsync();
    expect(connect).toHaveBeenCalledTimes(3);
  },
);

it("tries again when the first connection to a machine that just woke fails", async () => {
  const connect = vi
    .fn(async () => tunnel().response)
    .mockRejectedValueOnce(new Error("address already in use"));
  const network = new GuestNetwork(connect);
  const waiting = network.ensure("a");
  await vi.advanceTimersByTimeAsync(10);
  await waiting;
  expect(connect).toHaveBeenCalledTimes(2);
  await network.disconnect();
});

it("backs off and stops even when each new tunnel reports ready then drops", async () => {
  const connect = vi.fn(async () => new Response(""));
  const network = new GuestNetwork(connect);
  await network.ensure("a");
  await vi.advanceTimersByTimeAsync(100);
  expect(connect).toHaveBeenCalledTimes(2);
  await vi.advanceTimersByTimeAsync(30_000);
  expect(network.failure?.aborted).toBe(true);
  expect(connect).toHaveBeenCalledTimes(5);
  expect(vi.getTimerCount()).toBe(0);
});

it.each(["stop", "timeout"])(
  "discards a late reconnect after %s, leaving the next lease alone",
  async (kind) => {
    const opening = Promise.withResolvers<Response>();
    const late = tunnel();
    const fresh = tunnel();
    const connect = vi
      .fn(async () => fresh.response)
      .mockResolvedValueOnce(new Response(""))
      .mockReturnValueOnce(opening.promise);
    const network = new GuestNetwork(connect);
    await network.ensure("a");
    await vi.advanceTimersByTimeAsync(10);
    const waiting = expect(network.ensure("a")).rejects.toThrow(
      kind === "stop" ? "stopped" : "could not reconnect",
    );
    if (kind === "stop") {
      await network.disconnect();
    } else {
      await vi.advanceTimersByTimeAsync(30_000);
    }
    await waiting;
    await network.ensure("b");
    opening.resolve(late.response);
    await vi.runAllTimersAsync();
    expect(late.cancel).toHaveBeenCalledOnce();
    expect(fresh.cancel).not.toHaveBeenCalled();
    expect(connect).toHaveBeenCalledTimes(3);
    await network.disconnect();
  },
);

function guestProcess() {
  const stdout = new TransformStream<Uint8Array, Uint8Array>();
  const exit = Promise.withResolvers<number>();
  const kill = vi.fn(() => exit.resolve(137));
  const guest = stdout.writable.getWriter();
  const ready = Buffer.alloc(9);
  ready.writeUInt32BE(5);
  ready.write("Y", 8);
  void guest.write(ready);
  const process = {
    stdout: stdout.readable,
    stdin: new WritableStream<Uint8Array>(),
    stderr: null,
    exitCode: exit.promise,
    output: async () => ({
      exitCode: await exit.promise,
      stdout: new ArrayBuffer(0),
      stderr: new ArrayBuffer(0),
    }),
    kill,
  };
  return { process, guest, kill, exit };
}

it("keeps a working tunnel when it is opened again, and for a caller that stopped watching", async () => {
  vi.useRealTimers();
  const ended = vi.fn();
  const kept = new KeptGuestNetwork(ended);
  const first = guestProcess();
  const start = vi.fn(async () => [first.process, async () => new Response()] as const);
  const watching = await kept.watch("machine", start);
  await watching.body?.cancel();
  const again = await kept.watch("machine", start);
  expect(start).toHaveBeenCalledOnce();
  expect(first.kill).not.toHaveBeenCalled();
  expect(ended).not.toHaveBeenCalled();

  const reader = again.body?.getReader();
  await kept.stop("other");
  expect(first.kill).not.toHaveBeenCalled();
  await kept.stop("machine");
  expect(first.kill).toHaveBeenCalledOnce();
  await first.guest.close();
  expect(await reader?.read()).toEqual({ done: true, value: undefined });
  expect(ended).toHaveBeenCalledWith("machine", {
    ms: expect.any(Number),
    stopped: true,
    exitCode: 137,
    stderr: "",
  });
});

it("starts a tunnel anew once the kept one ended, or for another machine", async () => {
  vi.useRealTimers();
  const ended = vi.fn();
  const kept = new KeptGuestNetwork(ended);
  const processes = [guestProcess(), guestProcess(), guestProcess()];
  let started = 0;
  const start = vi.fn(async () => {
    const next = processes[started++];
    if (!next) {
      throw new Error("No process left");
    }
    return [next.process, async () => new Response()] as const;
  });
  const lost = (await kept.watch("a", start)).body?.getReader();
  await processes[0]?.guest.abort(new Error("provider closed the stream"));
  await expect(lost?.read()).rejects.toThrow("Guest proxy disconnected");
  expect(processes[0]?.kill).toHaveBeenCalledOnce();
  expect(ended).toHaveBeenCalledWith("a", {
    ms: expect.any(Number),
    stopped: false,
    error: expect.any(Error),
    stderr: "",
  });

  await kept.watch("a", start);
  expect(start).toHaveBeenCalledTimes(2);
  await kept.watch("b", start);
  expect(start).toHaveBeenCalledTimes(3);
  expect(processes[1]?.kill).toHaveBeenCalledOnce();
  expect(processes[2]?.kill).not.toHaveBeenCalled();
  expect(kept.key).toBe("b");
});

it("ends the tunnel of a machine it never saw open, as after its object restarted", async () => {
  const close = vi.fn(async (_id: string) => {});
  const network = new GuestNetwork(async () => tunnel().response, close);
  await network.disconnect("a");
  expect(close.mock.calls).toEqual([["a"]]);
  await network.ensure("b");
  await network.disconnect();
  expect(close.mock.calls).toEqual([["a"], ["b"]]);
  await network.disconnect();
  expect(close).toHaveBeenCalledTimes(2);
});

it("places each agent's relay beside the machines, under a name an earlier relay elsewhere can't have", () => {
  const getByName = vi.fn();
  guestRelay(fake<Parameters<typeof guestRelay>[0]>({ getByName }), "agent");
  expect(getByName).toHaveBeenCalledExactlyOnceWith("wnam:agent", { locationHint: "wnam" });
  expect(relayName("agent")).toBe("wnam:agent");
});

it("opens at most six requests in one helper, and gives a freed place away again", async () => {
  const helpers: Array<number> = [];
  const request = spread(async (_, helper) => {
    helpers.push(helper);
    return new Response();
  });
  const ends = Array.from({ length: 13 }, () => Promise.withResolvers<void>());
  for (const { promise } of ends) {
    await request(new Request("https://example.com"), promise);
  }
  expect(helpers).toEqual([0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 1, 1, 2]);
  ends[7]?.resolve();
  await ends[7]?.promise;
  await Promise.resolve();
  await request(new Request("https://example.com"), new Promise(() => {}));
  expect(helpers.at(-1)).toBe(1);
});

it("says with what exit code a proxy that ended by itself went, and the last it wrote to stderr", async () => {
  vi.useRealTimers();
  const ended = vi.fn();
  const kept = new KeptGuestNetwork(ended);
  const crashed = guestProcess();
  const stderr = new TransformStream<Uint8Array, Uint8Array>();
  const watching = await kept.watch("machine", async () => [
    { ...crashed.process, stderr: stderr.readable },
    async () => new Response(),
  ]);
  const said = stderr.writable.getWriter();
  await said.write(new TextEncoder().encode(`${"x".repeat(5000)}\nAttributeError: 'NoneType'`));
  await said.close();
  await crashed.guest.close();
  crashed.exit.resolve(1);
  await watching.body?.getReader().read();
  expect(ended).toHaveBeenCalledWith("machine", {
    ms: expect.any(Number),
    stopped: false,
    exitCode: 1,
    stderr: expect.stringMatching(/^x{3973}\nAttributeError: 'NoneType'$/),
  });
});
