import { describe, expect, it } from "vite-plus/test";
import { planText, readPlan } from "../src/plan.ts";

const steps = ["Read the bookings", "Find a car"];

describe("an agent's plan", () => {
  it("starts with its steps, and goes on with a number alone", () => {
    const plan = readPlan({ steps: [" Read the bookings ", "Find a car"] }, undefined);
    expect(plan).toEqual({ steps, done: 0 });
    expect(readPlan({ done: 1 }, { steps, done: 0 })).toEqual({ steps, done: 1 });
    expect(planText({ steps, done: 1 })).toBe("1 of 2 done, now: Find a car");
    expect(planText({ steps, done: 2 })).toBe("2 of 2 done");
    expect(readPlan({ steps: [] }, { steps, done: 1 })).toEqual({ steps: [], done: 0 });
  });

  it.for([
    [{ done: 1 }, "no plan yet"],
    [{ steps, done: 3 }, "from 0 to 2"],
    [{ steps, done: "1" }, "from 0 to 2"],
    [{ steps: [" "] }, "empty"],
    [{ steps: ["a".repeat(81)] }, "longer than 80"],
    [{ steps: Array.from({ length: 13 }, (_, at) => `Step ${at}`) }, "at most 12"],
  ] as const)("refuses %j", ([args, why]) => {
    expect(readPlan(args, undefined)).toMatchObject({ message: expect.stringContaining(why) });
  });
});
