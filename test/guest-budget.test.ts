import { expect, it, vi } from "vite-plus/test";
import { GuestBudget } from "../src/guest-budget.ts";
import { fixture, frame, ready, start } from "./guest-tunnel-fixture.ts";

it("shares one pending renewal across concurrent requests and many small fragments", async () => {
  const pending = Promise.withResolvers<void>();
  const renew = vi.fn(() => pending.promise);
  const budget = new GuestBudget(renew);
  for (let i = 0; i < 2047; i++) {
    if (budget.consume(1)) {
      throw new Error("premature stall");
    }
  }
  expect(renew).not.toHaveBeenCalled();
  const wait = budget.consume(1);
  expect(wait).toBeDefined();
  expect(budget.consume(1000)).toBe(wait);
  expect(renew).toHaveBeenCalledOnce();
  pending.resolve();
  await wait;
  expect(budget.consume(32)).toBeUndefined();
});

it("does not depend on bytes or message count during slow transfers", async () => {
  vi.useFakeTimers();
  try {
    const renew = vi.fn(async () => {});
    const budget = new GuestBudget(renew);
    vi.advanceTimersByTime(10_000);
    await budget.consume(1);
    expect(renew).toHaveBeenCalledOnce();
    expect(budget.consume(1)).toBeUndefined();
  } finally {
    vi.useRealTimers();
  }
});

it("ends the tunnel if the next window fails", async () => {
  const budget = new GuestBudget(async () => {
    throw new Error("relay offline");
  });
  const io = fixture(
    async () => new Response(Buffer.alloc(1024)),
    undefined,
    (bytes) => budget.consume(bytes > 1000 ? 64 * 1024 * 1024 : bytes),
  );
  await io.guest.write(Buffer.concat([ready, start(1)]));
  await io.ready;
  await expect(io.closed).rejects.toThrow("relay offline");
});

it("pauses and resumes a single POST and its response across multiple events without replay", async () => {
  let renewals = 0;
  const budget = new GuestBudget(async () => {
    renewals++;
    await new Promise<void>((resolve) => {
      setImmediate(resolve);
    });
  });
  const send = vi.fn(async (request: Request) => new Response(request.body));
  const io = fixture(send, undefined, (bytes) => budget.consume(bytes * 1024));
  await io.guest.write(Buffer.concat([ready, start(41, { method: "POST", body: true })]));
  await io.ready;
  const bodies = Array.from({ length: 12 }, (_, n) => Buffer.alloc(128 * 1024, n));
  for (const bytes of bodies) {
    await io.guest.write(frame(41, "D", bytes));
  }
  await io.guest.write(frame(41, "E"));
  const frames = await io.wait(41, "E");
  expect(send).toHaveBeenCalledOnce();
  expect(renewals).toBeGreaterThan(1);
  expect(frames.filter((f) => f.type !== "D").map((f) => f.type)).toEqual(["H", "E"]);
  const received = Buffer.concat(frames.filter((f) => f.type === "D").map((f) => f.data));
  expect(received.equals(Buffer.concat(bodies))).toBe(true);
  await io.close();
});
