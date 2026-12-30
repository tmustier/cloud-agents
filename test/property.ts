import { configureGlobal } from "fast-check";

const seconds = Number(process.env["PROPERTY_SECONDS"] ?? 0);
const seed = process.env["PROPERTY_SEED"];
const path = process.env["PROPERTY_PATH"];

configureGlobal({
  // agent-default (not a user rule): 2026-12-30 — `npm test` tries the same cases each time, so that it only fails for
  // the change at hand. `npm run test:properties` tries others.
  seed: seed === undefined ? (seconds > 0 ? Date.now() : 20_261_230) : Number(seed),
  // agent-default (not a user rule): 2026-12-30
  numRuns: seconds > 0 ? 1_000_000 : 100,
  ...(path !== undefined && { path, endOnFailure: true }),
  ...(seconds > 0 && {
    interruptAfterTimeLimit: seconds * 1000,
    markInterruptAsFailure: false,
  }),
});

export * as fc from "fast-check";
