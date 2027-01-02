import { expect, it, vi } from "vite-plus/test";
import { readAgain } from "../src/read-again.ts";

const lost = (marks: { retryable: boolean; overloaded?: boolean }) =>
  Object.assign(new Error("The object's server ended"), marks);

const failing = (...errors: Array<Error>) => {
  let calls = 0;
  return {
    calls: () => calls,
    read: () => {
      const error = errors[calls++];
      return error === undefined ? Promise.resolve("key") : Promise.reject(error);
    },
  };
};

it("reads again when the other object was lost during the call, and nothing else", async () => {
  vi.stubGlobal("scheduler", { wait: () => Promise.resolve() });
  const twice = failing(lost({ retryable: true }), lost({ retryable: true }));
  expect(await readAgain(twice.read, [0, 0])).toBe("key");
  for (const error of [
    new Error("no"),
    lost({ retryable: false }),
    lost({ retryable: true, overloaded: true }),
  ]) {
    const once = failing(error);
    await expect(readAgain(once.read, [0, 0])).rejects.toBe(error);
    expect(once.calls()).toBe(1);
  }
  const always = lost({ retryable: true });
  await expect(readAgain(failing(always, always, always).read, [0, 0])).rejects.toBe(always);
  vi.unstubAllGlobals();
});
