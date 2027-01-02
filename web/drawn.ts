export type Point = { readonly ms: number; readonly at: number };

/** Leaves out the points that a straight line between the others passes within `slack`. */
export function thinned(points: ReadonlyArray<Point>, slack: number): ReadonlyArray<Point> {
  const first = points.at(0);
  const last = points.at(-1);
  if (first === undefined || last === undefined) {
    return points;
  }
  let furthest = slack;
  let split = 0;
  for (const [which, { ms, at }] of points.entries()) {
    const way = (ms - first.ms) / (last.ms - first.ms);
    const off = Math.abs(first.at + (last.at - first.at) * way - at);
    if (off > furthest) {
      furthest = off;
      split = which;
    }
  }
  return split === 0
    ? [first, last]
    : [
        ...thinned(points.slice(0, split + 1), slack),
        ...thinned(points.slice(split), slack).slice(1),
      ];
}

export type Drawn = {
  readonly from: Keyframe;
  readonly to: Keyframe;
  /** What `from` and `to` stand for. */
  readonly span: readonly [number, number];
  readonly slack: number;
};

/** Takes an element through points that were reckoned: as an easing, for an iPhone works out every keyframe before it draws the first. */
export function draw(
  element: Element,
  points: ReadonlyArray<Point>,
  { from, to, span: [least, most], slack }: Drawn,
  timing: KeyframeAnimationOptions = {},
): Animation {
  const lasts = Math.max(1, points.at(-1)?.ms ?? 1);
  const stops = thinned(points, slack).map(
    ({ ms, at }) =>
      `${((at - least) / (most - least)).toFixed(4)} ${((ms / lasts) * 100).toFixed(2)}%`,
  );
  return element.animate([from, to], {
    ...timing,
    duration: lasts,
    easing: `linear(${stops.join(", ")})`,
  });
}
