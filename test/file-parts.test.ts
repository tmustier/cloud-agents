import { afterEach, expect, it, vi } from "vite-plus/test";
import { PART, partsOf, STARTED } from "../web/file-parts.ts";

const asked = vi.hoisted(() => vi.fn<(url: string, init: RequestInit) => Promise<Response>>());
vi.mock("../web/owner.ts", () => ({ fetchForOwner: asked }));

const size = STARTED + 2 * PART + 10;
const whole = new Uint8Array(size).map((_, at) => at % 251);
const { signal } = new AbortController();

const answer = (_url: string, init: RequestInit) => {
  const [, from, to] =
    /^bytes=(\d+)-(\d+)$/.exec(new Headers(init.headers).get("range") ?? "") ?? [];
  return Promise.resolve(
    new Response(whole.slice(Number(from), Number(to) + 1), {
      status: from === undefined ? 200 : 206,
    }),
  );
};

afterEach(() => {
  vi.useRealTimers();
  asked.mockReset();
});

it("reads across what came first and what it asks for, each part once", async () => {
  asked.mockImplementation(answer);
  const parts = partsOf("/file", size, Promise.resolve(whole.slice(0, STARTED)));
  expect(await parts.read(10, 20, signal)).toEqual(whole.slice(10, 20));
  expect(asked).not.toHaveBeenCalled();
  const [begin, end] = [STARTED - 5, STARTED + PART + 5];
  expect(await parts.read(begin, end, signal)).toEqual(whole.slice(begin, end));
  expect(asked).toHaveBeenCalledTimes(2);
  await parts.readAhead(signal);
  expect(await parts.read(size - 12, size, signal)).toEqual(whole.slice(size - 12));
  expect(asked).toHaveBeenCalledTimes(3);
});

it("asks for the beginning itself when its first request was broken off", async () => {
  asked.mockImplementation(answer);
  const parts = partsOf("/file", size, Promise.reject(new Error("left")));
  expect(await parts.read(0, 4, signal)).toEqual(whole.slice(0, 4));
});

it("asks again for a part that didn't come", async () => {
  vi.useFakeTimers();
  asked.mockRejectedValueOnce(new TypeError("offline")).mockImplementation(answer);
  const parts = partsOf("/file", size, Promise.resolve(whole.slice(0, STARTED)));
  const read = parts.read(size - 3, size, signal);
  await vi.runAllTimersAsync();
  expect(await read).toEqual(whole.slice(size - 3));
});
