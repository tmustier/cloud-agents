import { expect, it } from "vite-plus/test";
import { endedWithItsObject, readAgain } from "../src/read-again.ts";

type Marks = {
  retryable?: boolean;
  overloaded?: boolean;
  durableObjectReset?: boolean;
  remote?: boolean;
};

/** An error as Cloudflare gives it to the one who called a Durable Object. */
const failure = (message: string, marks: Marks) => Object.assign(new Error(message), marks);
const reset = () =>
  failure("Internal error in Durable Object storage caused object to be reset", {
    durableObjectReset: true,
  });
const lost = () => failure("Network connection lost.", { retryable: true });

const failing = (...errors: Array<unknown>) => {
  let calls = 0;
  return {
    calls: () => calls,
    read: async () => {
      if (calls < errors.length) {
        throw errors[calls++];
      }
      calls++;
      return "key";
    },
  };
};

it.each([
  ["the object was reset", reset()],
  ["the connection to it was lost", lost()],
  ["a deploy reset it", new Error("Durable Object reset because its code was updated.")],
  [
    "its server ended, on a host of our own",
    failure("The object's server ended during the call", { retryable: true }),
  ],
])("reads again when %s", async (_, error) => {
  const once = failing(error);
  expect(await readAgain(once.read, [0, 0])).toBe("key");
  expect(once.calls()).toBe(2);
});

it.each([
  [
    "the object is overloaded",
    failure("Durable Object is overloaded.", { overloaded: true, retryable: true }),
  ],
  ["the object threw", failure("No such agent", { remote: true })],
  ["it is marked as not worth another try", failure("no", { retryable: false })],
  ["something else was thrown", "no"],
])("does not read again when %s", async (_, error) => {
  const once = failing(error, reset());
  await expect(readAgain(once.read, [0, 0])).rejects.toBe(error);
  expect(once.calls()).toBe(1);
  expect(endedWithItsObject(error)).toBe(false);
});

it("reads once more than it waits, and then says what the last read failed with", async () => {
  const last = lost();
  const always = failing(reset(), reset(), last, reset());
  await expect(readAgain(always.read, [0, 0])).rejects.toBe(last);
  expect(always.calls()).toBe(3);
  const twice = failing(reset(), lost());
  expect(await readAgain(twice.read, [0, 0])).toBe("key");
});

it("waits before it reads again", async () => {
  const once = failing(reset());
  const from = performance.now();
  expect(await readAgain(once.read, [40])).toBe("key");
  expect(performance.now() - from).toBeGreaterThanOrEqual(39);
});
