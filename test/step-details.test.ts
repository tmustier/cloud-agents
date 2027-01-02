import { expect, it } from "vite-plus/test";
import type { TimelineEntry } from "../src/timeline.ts";
import { StepDetails } from "../web/step-details.ts";

const entry = (id: number): TimelineEntry => ({ id, role: "tool", parts: [] });

it("asks once for what several steps want at the same time, and never again for what it has", async () => {
  const asked: Array<Array<number>> = [];
  const details = new StepDetails("one", async (_agent, ids) => {
    asked.push([...ids]);
    return ids.map(entry);
  });
  await Promise.all([details.load([1, 2]), details.load([2, 3]), details.load([1])]);
  await details.load([3, 1]);
  expect(asked).toEqual([[1, 2, 3]]);
});

it("asks for no more at once than the server reads", async () => {
  const asked: Array<number> = [];
  const details = new StepDetails("one", async (_agent, ids) => {
    asked.push(ids.length);
    return ids.map(entry);
  });
  await details.load(Array.from({ length: 230 }, (_, at) => at + 1));
  expect(asked).toEqual([100, 100, 30]);
  expect(details.found().size).toBe(230);
});

it("says what went wrong to whoever opens a step, and reads it on the next try", async () => {
  let works = false;
  const details = new StepDetails("one", async (_agent, ids) => {
    if (!works) {
      throw new Error("No connection");
    }
    return ids.map(entry);
  });
  details.ahead([1]);
  await expect(details.load([1])).rejects.toThrow("No connection");
  works = true;
  await details.load([1]);
  expect(details.found().has(1)).toBe(true);
});
