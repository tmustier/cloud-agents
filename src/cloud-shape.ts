export const HEART = { cx: 50, cy: 51, r: 21 };
export const PUFFS = [
  { cx: 57, cy: 33, r: 14 },
  { cx: 73, cy: 46, r: 13 },
  { cx: 66, cy: 63, r: 13 },
  { cx: 43, cy: 66, r: 13 },
  { cx: 28, cy: 53, r: 13 },
  { cx: 37, cy: 36, r: 13.5 },
];
export const PUFFS_OF_CLOUD = [HEART, ...PUFFS];
export const EDGE = 5;
export const SMALL_EDGE = 9;
export const FOOT_Y = 79;
/** Single-contour perimeter around the cloud puffs, for outlines and cutouts. */
export const OUTLINE =
  "M45.3 25.3A14 14 0 0 1 71.0 33.2A13 13 0 0 1 78.0 58.0A13 13 0 0 1 55.3 70.3A13 13 0 0 1 30.0 65.8A13 13 0 0 1 24.3 40.5A13.5 13.5 0 0 1 45.3 25.3Z";

export function fluffOf(
  edge: number,
  radii: ReadonlyArray<number> = PUFFS_OF_CLOUD.map(({ r }) => r),
): string {
  return PUFFS_OF_CLOUD.map(({ cx, cy, r }, index) => {
    const inner = ((radii[index] ?? r) - edge / 2).toFixed(2);
    return `M${cx} ${cy}m-${inner} 0a${inner} ${inner} 0 1 0 ${2 * Number(inner)} 0a${inner} ${inner} 0 1 0 ${-2 * Number(inner)} 0Z`;
  }).join("");
}
