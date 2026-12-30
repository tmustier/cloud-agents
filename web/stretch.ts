import { EDGE, FOOT_Y, PUFFS_OF_CLOUD } from "../src/cloud-shape.ts";

const STEPS = 48;
/** How high the cloud is over its foot. */
const HEIGHT = 60;
const MIDDLE_X = 50;
/** How much slimmer the foot gets for each unit that the cloud is longer. */
const SLIMS = 0.0055;

/** The edges of its puffs, from the middle of its foot, with room for the line around them. */
const EDGES = PUFFS_OF_CLOUD.map(({ cx, cy, r: outer }) =>
  Array.from({ length: STEPS }, (_, step) => {
    const r = outer - EDGE / 2;
    const turn = (step / STEPS) * 2 * Math.PI;
    return { x: cx + r * Math.cos(turn) - MIDDLE_X, up: FOOT_Y - cy - r * Math.sin(turn) };
  }),
);
/** Closes the gap between its two lowest puffs, which would be legs once they are long. */
const FILLED = { x: 4.5, up: 12, r: 11.5 - EDGE / 2, by: 10 };

/** How far up something is once the cloud is `longer`: it gives most near its foot, so its head stays round. */
export function upBy(up: number, longer: number): number {
  const way = Math.min(1, Math.max(0, up / HEIGHT));
  return up + longer * (1 - (1 - way) ** 1.5);
}

/** The outline of the cloud with its foot where it was and its head this much further away. */
export function stretched(longer: number): string {
  const place = ({ x, up }: { x: number; up: number }) => {
    const way = Math.min(1, Math.max(0, up / HEIGHT));
    const slim = 1 - longer * SLIMS * (1 - way) ** 1.3;
    return `${(MIDDLE_X + x * slim).toFixed(1)} ${(FOOT_Y - upBy(up, longer)).toFixed(1)}`;
  };
  const r = FILLED.r * Math.min(1, Math.max(0, longer / FILLED.by));
  const filling = Array.from({ length: STEPS }, (_, step) => {
    const turn = (step / STEPS) * 2 * Math.PI;
    return { x: FILLED.x + r * Math.cos(turn), up: FILLED.up - r * Math.sin(turn) };
  });
  return [...EDGES, filling].map((edge) => `M${edge.map(place).join("L")}Z`).join("");
}
