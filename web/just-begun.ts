// agent-default (not a user rule): 2027-01-01 — no screen draws two frames this close together.
const SAME_FRAME_MS = 1;

// Chrome's rounding leaves the `startTime` of an animation that began this frame a hair off its timeline's time, such
// as 3287.7000000000003 and 3287.7, and its `currentTime` a hair off 0.
export const hasJustBegun = ({
  pending,
  currentTime,
}: Pick<Animation, "pending" | "currentTime">): boolean =>
  !pending && typeof currentTime === "number" && Math.abs(currentTime) < SAME_FRAME_MS;
