/** The cloud's tug of war with a finger: one heave after another, all its parts on the same clock. */

// agent-default (not a user rule): 2027-01-01 — how long a heave takes, rest included.
export const HEAVE_MS = 2100;
const STEPS = 130;
const DEGREES = 2 * Math.PI;

type Way = ReadonlyArray<readonly [at: number, value: number]>;

// agent-default (not a user rule): 2027-01-01 — when within a heave the cloud gathers itself, pulls, trembles with its eyes squeezed shut and gets its breath back.
const PULLS: Way = [
  [0, 0],
  [0.09, -0.3],
  [0.25, 1.06],
  [0.33, 0.97],
  [0.7, 1],
  [0.87, -0.05],
  [0.95, 0],
  [1, 0],
];
const TREMBLES: Way = [
  [0, 0],
  [0.25, 0],
  [0.34, 1],
  [0.64, 1],
  [0.74, 0],
  [1, 0],
];
const SHUTS = { at: 0.1, opens: 0.77, takes: 0.035 };
/** How many times it trembles in a heave: two that don't go together, so that no round of it is seen. */
const TREMORS = [19, 31] as const;
/** When each drop of sweat flies off. */
const DROPS = [0.28, 0.37, 0.5, 0.59];
const DROP_LASTS = 0.24;

const within = (value: number) => Math.min(1, Math.max(0, value));
export const smooth = (way: number): number => way * way * (3 - 2 * way);
export const mix = (from: number, to: number, way: number): number => from + (to - from) * way;

function on(way: Way, now: number): number {
  const next = way.findIndex(([at]) => at > now);
  const [from, was] = way[next - 1] ?? way.at(-1) ?? [0, 0];
  const [to, will] = way[next] ?? [1, was];
  return to === from ? was : mix(was, will, smooth((now - from) / (to - from)));
}

const tremorOf = (now: number, turn: number) =>
  on(TREMBLES, now) *
  TREMORS.reduce((sum, times, one) => sum + Math.sin(DEGREES * (times * now + turn * one)) / 2, 0);

/** How far its eyes are shut: 1 where it has them squeezed. */
const shutAt = (now: number) =>
  smooth(within((now - SHUTS.at) / SHUTS.takes)) *
  (1 - smooth(within((now - SHUTS.opens) / SHUTS.takes)));

const framesOf = (at: (now: number) => Keyframe): Array<Keyframe> =>
  Array.from({ length: STEPS + 1 }, (_, step) => ({ offset: step / STEPS, ...at(step / STEPS) }));

/** It leans back and gets a little taller and slimmer, always as the same cloud. */
const BODY = framesOf((now) => {
  const pull = on(PULLS, now);
  const turned = 7 * pull + 0.8 * tremorOf(now, 0);
  return {
    transform: `translateX(${(0.5 * tremorOf(now, 0.3)).toFixed(2)}px) rotate(${turned.toFixed(2)}deg) scale(${(1 - 0.03 * pull).toFixed(4)}, ${(1 + 0.07 * pull).toFixed(4)})`,
  };
});

/** What it holds comes up with its paws. */
const HELD = framesOf((now) => {
  const up = 7 * Math.max(0, on(PULLS, now)) + 0.35 * tremorOf(now, 0.6);
  return { transform: `translateY(${(-up).toFixed(2)}px)` };
});

const OPEN_EYES = framesOf((now) => ({
  transform: `scaleY(${(1 - 1.7 * Math.min(0.5, shutAt(now))).toFixed(3)})`,
}));
const SHUT_EYES = framesOf((now) => ({
  transform: `scale(${mix(0.6, 1, within(2 * shutAt(now) - 1)).toFixed(3)})`,
}));
/** One pair of eyes gives way to the other at once, half way through a blink. */
const swapped = (before: number, after: number): Array<Keyframe> => {
  const offsets = [SHUTS.at, SHUTS.opens].map((at) => at + SHUTS.takes / 2);
  const [shut = 0, opens = 1] = offsets;
  return [
    { offset: 0, opacity: before },
    { offset: shut, opacity: before },
    { offset: shut, opacity: after },
    { offset: opens, opacity: after },
    { offset: opens, opacity: before },
    { offset: 1, opacity: before },
  ];
};

const dropFrames = (begins: number, side: number) =>
  framesOf((now) => {
    const way = within((now - begins) / DROP_LASTS);
    const x = side * 24 * way;
    const y = -34 * way + 52 * way * way;
    const size = smooth(within(way * 5));
    // Its tip, the top left corner, trails behind it.
    const turned = (Math.atan2(34 - 104 * way, -24 * side) * 180) / Math.PI + 135;
    return {
      opacity: way === 0 || way === 1 ? 0 : Number((1 - within((way - 0.6) / 0.4)).toFixed(2)),
      transform: `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px) rotate(${turned.toFixed(0)}deg) scale(${size.toFixed(2)})`,
    };
  });

/** Has all parts of `tugging` and the heading it holds heave until the returned animations are cancelled. */
export function heave(tugging: HTMLElement, heading: HTMLElement | null): Array<Animation> {
  const parts: ReadonlyArray<readonly [Element | null, Array<Keyframe>]> = [
    [tugging.querySelector(".heaves"), BODY],
    [tugging.querySelector(".hauls"), HELD],
    [heading, HELD],
    [tugging.querySelector(".open-eyes"), OPEN_EYES],
    [tugging.querySelector(".open-eyes"), swapped(1, 0)],
    [tugging.querySelector(".shut-eyes"), SHUT_EYES],
    [tugging.querySelector(".shut-eyes"), swapped(0, 1)],
    ...[...tugging.querySelectorAll(".sweat > i")].map(
      (drop, which) =>
        [drop, dropFrames(DROPS[which] ?? 0, which < DROPS.length / 2 ? 1 : -1)] as const,
    ),
  ];
  return parts.flatMap(([part, frames]) =>
    part === null ? [] : [part.animate(frames, { duration: HEAVE_MS, iterations: Infinity })],
  );
}
