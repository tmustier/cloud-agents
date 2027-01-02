// agent-default (not a user rule): 2026-12-29 — how often a running job is looked at: every 2 s at first, then less
// often, every 15 s once it is a minute old. Most runs end within seconds, and a finished container costs money until
// it is seen.
const FIRST_POLL_MS = 2000;
const POLL_MS = 15_000;
// agent-default (not a user rule): 2026-12-29 — how long a run's container may take to start before it counts as lost.
// Sandbox starts took up to 24 s in live tests.
const STARTING_MS = 60_000;

export function pollDelay(age: number): number {
  return Math.min(POLL_MS, Math.max(FIRST_POLL_MS, age / 4));
}

export function isStarting(age: number, sawItStop: boolean): boolean {
  return !sawItStop && age < STARTING_MS;
}
