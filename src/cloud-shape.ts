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
/** How wide a line around the cloud is, in its own units. What is drawn over it hides the inner half. */
export const EDGE = 5;
/** The same around a cloud as small as a letter, to be seen at that size. */
export const SMALL_EDGE = 9;
/** The lowest edge of the cloud. */
export const FOOT_Y = 79;

/** Its puffs, with radii of their own where given, so that a line of this width around them ends where the cloud does. */
export function fluffOf(
  edge: number,
  radii: ReadonlyArray<number> = PUFFS_OF_CLOUD.map(({ r }) => r),
): string {
  return PUFFS_OF_CLOUD.map(({ cx, cy, r }, index) => {
    const inner = ((radii[index] ?? r) - edge / 2).toFixed(2);
    return `M${cx} ${cy}m-${inner} 0a${inner} ${inner} 0 1 0 ${2 * Number(inner)} 0a${inner} ${inner} 0 1 0 ${-2 * Number(inner)} 0Z`;
  }).join("");
}
