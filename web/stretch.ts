import { EDGE, FOOT_Y, HEART, PUFFS } from "../src/cloud-shape.ts";

/** Between which heights over its foot the middles of its puffs are. */
const LOWEST = 13;
const HIGHEST = 46;
/** What each unit that the cloud is longer adds to the size of its puffs, and takes from its width. */
const GROWS = 0.004;
const SLIMS = 0.003;
/** How much of its width goes with that where it is widest, so that nothing sticks out like an arm. */
const SLIMS_WIDEST = 0.007;
/** How far its inside reaches past the middles of the highest and the lowest puff. */
const PAST = 6;
/** The puffs that swell up between two others as those move apart: how large, how far out, and once it is how much longer. */
const NEW = { r: 14, out: 2, by: 24 };

type Puff = { readonly x: number; readonly y: number; readonly r: number };

/** How far up something is once the cloud is `longer`. */
export function upBy(up: number, longer: number): number {
  return up + (longer * (up - LOWEST)) / (HIGHEST - LOWEST) + LOWEST * GROWS * longer;
}

/** An ellipse that leaves room for the line around the cloud. */
function ellipse(x: number, y: number, outerX: number, outerY: number): string {
  const [rx, ry] = [Math.max(0, outerX - EDGE / 2), Math.max(0, outerY - EDGE / 2)];
  const [across, down, wide] = [rx, ry, 2 * rx].map((one) => one.toFixed(1));
  return `M${(x - rx).toFixed(1)} ${y.toFixed(1)}a${across} ${down} 0 1 0 ${wide} 0a${across} ${down} 0 1 0 -${wide} 0Z`;
}

function between(one: Puff, other: Puff, swollen: number): Puff {
  const x = (one.x + other.x) / 2;
  const isAtSide = Math.abs(one.y - other.y) > Math.abs(one.x - other.x) / 2;
  return {
    x: x + (isAtSide ? Math.sign(x - HEART.cx) * NEW.out * swollen : 0),
    y: (one.y + other.y) / 2,
    r: NEW.r * swollen,
  };
}

/**
 * The cloud with its foot where it was and its top this much further up. Its puffs stay round: they move apart, and
 * others come up between them, so that it is a taller cloud rather than one with a head and limbs.
 */
export function stretched(longer: number): string {
  const size = 1 + longer * GROWS;
  const puffs = PUFFS.map(({ cx, cy, r }): Puff => {
    const aside = cx - HEART.cx;
    const slims = Math.abs(aside) > HEART.r ? SLIMS_WIDEST : SLIMS;
    return {
      x: HEART.cx + aside * (1 - longer * slims),
      y: FOOT_Y - upBy(FOOT_Y - cy, longer),
      r: r * size,
    };
  });
  const swollen = Math.min(1, Math.max(0, longer / NEW.by));
  const others = puffs.slice(1).flatMap((puff, index) => {
    const last = puffs[index];
    return swollen === 0 || last === undefined ? [] : [between(last, puff, swollen)];
  });
  const [low, high] = [upBy(LOWEST, longer), upBy(HIGHEST, longer)];
  const inside = ellipse(
    HEART.cx,
    FOOT_Y - (low + high) / 2,
    HEART.r * size,
    (high - low) / 2 + PAST,
  );
  return [inside, ...[...puffs, ...others].map(({ x, y, r }) => ellipse(x, y, r, r))].join("");
}
