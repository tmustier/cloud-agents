import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import { Question } from "../web/question.ts";
import { forgetAll } from "../web/kept.ts";

/** A question whose answers come when the test gives them, in any order. */
function asked<T>(options?: ConstructorParameters<typeof Question<T>>[2], name = "things") {
  const waiting: Array<{ give: (value: T) => void; fail: (error: Error) => void }> = [];
  const read = vi.fn(
    () =>
      new Promise<T>((give, fail) => {
        waiting.push({ give, fail });
      }),
  );
  const question = new Question<T>(name, read, options);
  const at = (index: number) => {
    const one = waiting[index];
    if (one === undefined) {
      throw new Error(`Asked ${waiting.length} times`);
    }
    return one;
  };
  return { question, read, at };
}

const whole = (value: string) => value;
const withoutAgents = ({ name }: { name: string; agents?: number }) => ({ name });
const settled = () =>
  new Promise<void>((resolve) => {
    setTimeout(resolve);
  });

beforeEach(() => {
  const items = new Map<string, string>();
  vi.stubGlobal("document", { getElementById: () => null, querySelector: () => null });
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => items.get(key) ?? null,
    setItem: (key: string, value: string) => void items.set(key, value),
    removeItem: (key: string) => void items.delete(key),
    key: (index: number) => [...items.keys()][index] ?? null,
    get length() {
      return items.size;
    },
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
});

it("asks once for all that want an answer at the same time", async () => {
  const { question, read, at } = asked<string>();
  const both = [question.look(), question.look()];
  at(0).give("a");
  await Promise.all(both);
  expect(read).toHaveBeenCalledOnce();
  expect(question.known()).toMatchObject({ value: "a", isWhole: true, isAsked: false });
});

it("never lets an older answer take the place of a newer one", async () => {
  const { question, at } = asked<string>();
  void question.refresh();
  void question.refresh();
  at(1).give("new");
  await settled();
  at(0).give("old");
  await settled();
  expect(question.known().value).toBe("new");
});

it("keeps a change of this page over an answer that was asked for before it", async () => {
  const { question, at } = asked<Array<string>>();
  void question.refresh();
  at(0).give(["a"]);
  await settled();
  void question.refresh();
  question.change((all) => [...all, "b"]);
  at(1).give(["a"]);
  await settled();
  expect(question.known().value).toEqual(["a", "b"]);
});

it("keeps what it knows when asking again fails, and says so", async () => {
  const { question, at } = asked<string>();
  void question.refresh();
  at(0).give("a");
  await settled();
  void question.refresh();
  at(1).fail(new Error("No luck"));
  await settled();
  expect(question.known()).toMatchObject({ value: "a", problem: { text: "No luck" } });
});

it("forgets a problem once nobody looks, unless it is all there is to show", async () => {
  const { question, at } = asked<string>();
  const leave = question.listen(() => undefined);
  void question.refresh();
  at(0).fail(new Error("Turned off"));
  await settled();
  leave();
  expect(question.known().problem?.text).toBe("Turned off");
  const leaveAgain = question.listen(() => undefined);
  void question.refresh();
  at(1).give("a");
  await settled();
  void question.refresh();
  at(2).fail(new Error("No luck"));
  await settled();
  leaveAgain();
  expect(question.known()).toMatchObject({ value: "a", problem: undefined });
});

it("asks what never changes only once", async () => {
  const { question, read, at } = asked<string>({ isFinal: true });
  void question.look();
  at(0).give("a");
  await settled();
  await question.look();
  question.again();
  await settled();
  expect(read).toHaveBeenCalledOnce();
});

it("begins with what the device kept of the last answer", async () => {
  const before = asked<{ name: string; agents?: number }>({ device: withoutAgents }, "kept-one");
  void before.question.refresh();
  before.at(0).give({ name: "a", agents: 3 });
  await settled();
  expect(before.question.known().value).toEqual({ name: "a", agents: 3 });
  const after = asked<{ name: string; agents?: number }>({ device: withoutAgents }, "kept-one");
  expect(after.question.known()).toMatchObject({ value: { name: "a" }, isWhole: false });
});

it("keeps the newest answers about single things on the device, and no more than it has room for", async () => {
  const text = "x".repeat(250_000);
  for (const name of ["of/a", "of/b", "of/c"]) {
    const { question, at } = asked<string>({ device: whole }, name);
    void question.refresh();
    at(0).give(text);
    await settled();
  }
  const kept = ["of/a", "of/b", "of/c"].map(
    (name) => asked<string>({ device: whole }, name).question.known().value !== undefined,
  );
  expect(kept).toEqual([false, true, true]);
});

it("asks anew for a screen that is open when another person signs in", async () => {
  const { question, at } = asked<string>();
  question.listen(() => undefined);
  void question.refresh();
  at(0).give("theirs");
  await settled();
  forgetAll();
  expect(question.known().value).toBeUndefined();
  await settled();
  at(1).give("mine");
  await settled();
  expect(question.known().value).toBe("mine");
});

it("shows nothing of one person to the next, an answer on its way included", async () => {
  const { question, at } = asked<string>({ device: whole }, "of-a-person");
  void question.refresh();
  at(0).give("theirs");
  await settled();
  void question.refresh();
  forgetAll();
  at(1).give("theirs");
  await settled();
  expect(question.known().value).toBeUndefined();
  expect(asked<string>({ device: whole }, "of-a-person").question.known().value).toBe(undefined);
});
