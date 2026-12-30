import { assert as assertWith } from "fast-check";
import type { Parameters, Property } from "fast-check";
import { setImmediate } from "node:timers/promises";

const seconds = Number(process.env["PROPERTY_SECONDS"] ?? 0);
const seed = process.env["PROPERTY_SEED"];
const path = process.env["PROPERTY_PATH"];
/** The real clock, also while a test has a false one. */
const now = performance.now.bind(performance);
const nextTurn = setImmediate;

// oxlint-disable-next-line import/export -- fast-check exports its functions with `export declare`, which the rule doesn't see
export * from "fast-check";

/** fast-check's `assert`, with the cases and the time that the command asks for. */
export async function assert<Ts>(
  property: Property<Ts>,
  parameters: Parameters<Ts> = {},
): Promise<void> {
  if (seconds === 0 || seed !== undefined) {
    await assertWith(property, {
      // agent-default (not a user rule): 2026-12-30 — `npm test` tries the same cases each time, so that it only fails
      // for the change at hand. `npm run test:properties` tries others.
      seed: 20_261_230,
      ...parameters,
      ...(seed !== undefined && { seed: Number(seed) }),
      ...(path !== undefined && { path, endOnFailure: true }),
    });
    return;
  }
  // `interruptAfterTimeLimit` of fast-check returns while the last case still runs, into the next property.
  const until = now() + seconds * 1000;
  let nextSeed = Date.now();
  do {
    await assertWith(property, { ...parameters, seed: nextSeed });
    nextSeed += 1;
    // V8 keeps what a WeakRef points to until the event loop goes round.
    await nextTurn();
  } while (now() < until);
}
