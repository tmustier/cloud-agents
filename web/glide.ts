// agent-default (not a user rule): 2026-12-28 — how much of its speed a list keeps for each millisecond after a finger let go, as iOS has it.
export const KEPT = 0.998;
// agent-default (not a user rule): 2026-12-28 — over how long before it lets go a finger's speed is taken.
export const SPEED_MS = 80;
// agent-default (not a user rule): 2026-12-28 — pixels per millisecond below which a list stands still.
export const STILL = 0.02;
// agent-default (not a user rule): 2026-12-28 — a finger that stays longer has not tapped.
export const TAP_MS = 500;
