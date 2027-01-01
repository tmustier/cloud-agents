/** The cloud's tug of war with a finger: it digs in once and then pulls without a rest, all its parts on the same clock. */

// agent-default (not a user rule): 2027-01-01 — how long it takes from its first grip to pulling with all it has, and after how long its swelling and its sweat come round again.
const DIGS_IN_MS = 440;
const ROUND_MS = 2100;

/** How hard it pulls as it digs in, which is less than 0 as it gathers itself: 1 is as hard as it does from then on. */
const DIGS_IN = [
  { offset: 0, pull: 0 },
  { offset: 0.3, pull: -0.3 },
  { offset: 0.82, pull: 1.08 },
  { offset: 1, pull: 1 },
];
/** How hard it pulls in the middle of a round. */
const SWELLS_TO = 1.25;
/** When in digging in it squeezes its eyes shut. */
const SHUTS = { at: 0.24, takes: 0.18 };
/** How long it takes to tremble once to and fro: two that don't go together, so that no round of it is seen. */
const TREMOR_MS = { sways: 110, shakes: 68 };
/** When in a round each drop of sweat flies off. */
const DROPS = [0.04, 0.15, 0.52, 0.63];
const DROP_LASTS = 0.24;
/** Where on its way a drop is drawn; it goes straight from one to the next. */
const DROP_AT = [0, 0.2, 0.4, 0.6, 0.8, 1];

const EASE = "cubic-bezier(0.333, 0, 0.667, 1)";
const SINE_OUT = "cubic-bezier(0.61, 1, 0.88, 1)";
const SINE_IN = "cubic-bezier(0.12, 0, 0.39, 0)";

const within = (value: number) => Math.min(1, Math.max(0, value));
export const smooth = (way: number): number => way * way * (3 - 2 * way);
export const mix = (from: number, to: number, way: number): number => from + (to - from) * way;

type Move = { readonly frames: Array<Keyframe>; readonly timing: KeyframeAnimationOptions };
type Pose = (pull: number) => Keyframe;

const digsIn = (frames: Array<Keyframe>): Move => ({
  frames,
  timing: { duration: DIGS_IN_MS, fill: "forwards" },
});

const over = (duration: number, frames: Array<Keyframe>): Move => ({
  frames,
  timing: { duration, delay: DIGS_IN_MS, iterations: Infinity },
});

/** Digs in, and then pulls harder and less hard, never less than with all it has. */
const pulls = (pose: Pose): Array<Move> => [
  digsIn(DIGS_IN.map(({ offset, pull }) => ({ offset, easing: EASE, ...pose(pull) }))),
  over(
    ROUND_MS,
    [1, SWELLS_TO, 1].map((pull) => ({ easing: EASE, ...pose(pull) })),
  ),
];

const trembles = (duration: number, far: number, pose: Pose): Move =>
  over(duration, [
    { ...pose(0), easing: SINE_OUT },
    { ...pose(far), easing: SINE_IN },
    { ...pose(0), easing: SINE_OUT },
    { ...pose(-far), easing: SINE_IN },
    pose(0),
  ]);

/** It leans back and gets a little taller and slimmer, always as the same cloud. */
const BODY: ReadonlyArray<Move> = [
  ...pulls((pull) => ({
    transform: `rotate(${(7 * pull).toFixed(2)}deg) scale(${(1 - 0.03 * pull).toFixed(4)}, ${(1 + 0.07 * pull).toFixed(4)})`,
  })),
  trembles(TREMOR_MS.sways, 0.6, (turned) => ({ rotate: `${turned}deg` })),
  trembles(TREMOR_MS.shakes, 0.35, (aside) => ({ translate: `${aside}px 0px` })),
];

/** What it holds comes up with its paws. */
const HELD: ReadonlyArray<Move> = [
  ...pulls((pull) => ({ transform: `translateY(${(-7 * Math.max(0, pull)).toFixed(2)}px)` })),
  trembles(TREMOR_MS.sways, 0.25, (down) => ({ translate: `0px ${down}px` })),
];

/** Its open eyes close, and give way at once to those squeezed shut, which stay so for as long as it pulls. */
const GIVE_WAY = SHUTS.at + SHUTS.takes / 2;
const OPEN_EYES = digsIn([
  { offset: 0, opacity: 1, transform: "none" },
  { offset: SHUTS.at, opacity: 1, transform: "none", easing: "ease-in" },
  { offset: GIVE_WAY, opacity: 1, transform: "scaleY(0.15)" },
  { offset: GIVE_WAY, opacity: 0, transform: "scaleY(0.15)" },
  { offset: 1, opacity: 0, transform: "scaleY(0.15)" },
]);
const SHUT_EYES = digsIn([
  { offset: 0, opacity: 0, transform: "scale(0.6)" },
  { offset: GIVE_WAY, opacity: 0, transform: "scale(0.6)" },
  { offset: GIVE_WAY, opacity: 1, transform: "scale(0.6)", easing: "ease-out" },
  { offset: SHUTS.at + SHUTS.takes, opacity: 1, transform: "none" },
  { offset: 1, opacity: 1, transform: "none" },
]);

function dropOf(begins: number, side: 1 | -1): Move {
  const flies = DROP_AT.map((way): Keyframe => {
    const x = side * 24 * way;
    const y = -34 * way + 52 * way * way;
    const climbs = (Math.atan((34 - 104 * way) / 24) * 180) / Math.PI;
    // Its tip, the top left corner, trails behind it.
    const turned = (side === 1 ? 180 - climbs : climbs) + 135;
    return {
      offset: Number((begins + DROP_LASTS * way).toFixed(3)),
      opacity: Number((1 - within((way - 0.6) / 0.4)).toFixed(2)),
      transform: `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px) rotate(${turned.toFixed(0)}deg) scale(${way === 0 ? 0 : 1})`,
    };
  });
  return over(ROUND_MS, [{ ...flies.at(0), offset: 0 }, ...flies, { ...flies.at(-1), offset: 1 }]);
}

/**
 * Has all parts of `tugging` and the heading it holds pull until the returned animations are cancelled. An iPhone works
 * out every keyframe anew before it draws: with one for each frame of the screen it drew nothing for half a second.
 */
export function heave(tugging: HTMLElement, heading: HTMLElement | null): Array<Animation> {
  const parts: ReadonlyArray<readonly [Element | null, ReadonlyArray<Move>]> = [
    [tugging.querySelector(".heaves"), BODY],
    [tugging.querySelector(".hauls"), HELD],
    [heading, HELD],
    [tugging.querySelector(".open-eyes"), [OPEN_EYES]],
    [tugging.querySelector(".shut-eyes"), [SHUT_EYES]],
    ...[...tugging.querySelectorAll(".sweat > i")].map(
      (drop, which) =>
        [drop, [dropOf(DROPS[which] ?? 0, which < DROPS.length / 2 ? 1 : -1)]] as const,
    ),
  ];
  return parts.flatMap(([part, moves]) =>
    part === null ? [] : moves.map(({ frames, timing }) => part.animate(frames, timing)),
  );
}
