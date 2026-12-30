import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import { GuestNetwork } from "../src/guest-network";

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
