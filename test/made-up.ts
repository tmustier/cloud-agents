import { assert as assertWith, interruptAfterTimeLimit } from "fast-check";
import type { Parameters, Property } from "fast-check";

const seconds = Number(process.env["PROPERTY_SECONDS"] ?? 0);
const seed = process.env["PROPERTY_SEED"];
const path = process.env["PROPERTY_PATH"];

// oxlint-disable-next-line import/export -- fast-check exports its functions with `export declare`, which the rule doesn't see
export * from "fast-check";

/** fast-check's `assert`, with the cases and the time that the command asks for. */
export function assert<Ts>(property: Property<Ts>, parameters: Parameters<Ts> = {}): Promise<void> {
  const plugins = parameters.plugins ?? [];
  return assertWith(property, {
    // agent-default (not a user rule): 2026-12-30 — `npm test` tries the same cases each time, so that it only fails
    // for the change at hand. `npm run test:properties` tries others.
    seed: 20_261_230,
    ...parameters,
    ...(seconds > 0 && {
      seed: Date.now(),
      numRuns: Number.MAX_SAFE_INTEGER,
      plugins: [...plugins, interruptAfterTimeLimit(seconds * 1000)],
    }),
    ...(seed !== undefined && { seed: Number(seed) }),
    ...(path !== undefined && { path, endOnFailure: true }),
  });
}
