import { isJsonObject } from "./parse.ts";

/** The steps of a task in the order they are done, and how many of them are. */
export type Plan = { steps: Array<string>; done: number };

// agent-default (not a user rule): 2026-12-28 — what fits on a phone without scrolling, a step to a line or two.
const MOST = { steps: 12, step: 80 };

/** Reads the arguments of `plan`, where a call without steps goes on with those of the plan `before`. */
export function readPlan(args: unknown, before: Plan | undefined): Plan | Error {
  const given = isJsonObject(args) ? args : {};
  const listed = given["steps"] ?? before?.steps;
  if (!Array.isArray(listed)) {
    return new Error("There is no plan yet: give its steps");
  }
  if (listed.length > MOST.steps) {
    return new Error(`A plan has at most ${MOST.steps} steps`);
  }
  const steps: Array<string> = [];
  for (const step of listed) {
    if (typeof step !== "string" || step.trim() === "" || step.trim().length > MOST.step) {
      return new Error(`A step is empty or longer than ${MOST.step} characters`);
    }
    steps.push(step.trim());
  }
  const done = given["done"] ?? 0;
  return typeof done !== "number" || !Number.isInteger(done) || done < 0 || done > steps.length
    ? new Error(`done is how many steps are over, from 0 to ${steps.length}`)
    : { steps, done };
}

/** What the list says of an agent that went quiet after a failed step, before its plan was done; undefined once it is. */
export function leftUndone(plan: Plan | undefined): string | undefined {
  const step = plan?.steps[plan.done];
  return plan === undefined || step === undefined
    ? undefined
    : `Stopped after a failed step, ${plan.done} of ${plan.steps.length} done: ${step}`;
}

export function planText({ steps, done }: Plan): string {
  if (steps.length === 0) {
    return "Your owner sees no plan.";
  }
  const now = steps[done];
  return `${done} of ${steps.length} done${now === undefined ? "" : `, now: ${now}`}`;
}
