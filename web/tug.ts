// agent-default (not a user rule): 2027-01-01 — how long it takes from its first grip to pulling with all it has, and after how long its swelling and its sweat come round again.
const DIGS_IN_MS = 440;
const ROUND_MS = 2100;

const DIGS_IN = [
  { offset: 0, pull: 0 },
  { offset: 0.3, pull: -0.3 },
  { offset: 0.82, pull: 1.08 },
  { offset: 1, pull: 1 },
];
const SWELLS_TO = 1.25;
const SHUTS = { at: 0.24, takes: 0.18 };
const TREMOR_MS = { sways: 110, shakes: 68 };
const DROPS = [
  { begins: 0.06, side: 1 },
  { begins: 0.54, side: -1 },
] as const;
const DROP_LASTS = 0.26;
const DROP_AT = [0, 0.2, 0.4, 0.6, 0.8, 1];

const EASE = "cubic-bezier(0.333, 0, 0.667, 1)";
const SINE_OUT = "cubic-bezier(0.61, 1, 0.88, 1)";
const SINE_IN = "cubic-bezier(0.12, 0, 0.39, 0)";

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

const BODY: ReadonlyArray<Move> = [
  ...pulls((pull) => ({
    transform: `rotate(${(7 * pull).toFixed(2)}deg) scale(${(1 - 0.03 * pull).toFixed(4)}, ${(1 + 0.07 * pull).toFixed(4)})`,
  })),
  trembles(TREMOR_MS.sways, 0.6, (turned) => ({ rotate: `${turned}deg` })),
  trembles(TREMOR_MS.shakes, 0.35, (aside) => ({ translate: `${aside}px 0px` })),
];

const HELD: ReadonlyArray<Move> = [
  ...pulls((pull) => ({ transform: `translateY(${(-7 * Math.max(0, pull)).toFixed(2)}px)` })),
  trembles(TREMOR_MS.sways, 0.25, (down) => ({ translate: `0px ${down}px` })),
];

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
    const turned = (side === 1 ? 180 - climbs : climbs) + 135;
    return {
      offset: Number((begins + DROP_LASTS * way).toFixed(3)),
      opacity: way === 0 ? 0 : Math.min(1, Number(((1 - way) / 0.4).toFixed(2))),
      transform: `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px) rotate(${turned.toFixed(0)}deg) scale(${way === 0 ? 0.3 : 1})`,
    };
  });
  return over(ROUND_MS, [{ ...flies.at(0), offset: 0 }, ...flies, { ...flies.at(-1), offset: 1 }]);
}

// An iPhone recomputes every keyframe before it draws: with one keyframe per screen frame it drew nothing for half a
// second.
export function heave(tugging: HTMLElement, heading: HTMLElement | null): Array<Animation> {
  const parts: ReadonlyArray<readonly [Element | null, ReadonlyArray<Move>]> = [
    [tugging.querySelector(".heaves"), BODY],
    [tugging.querySelector(".hauls"), HELD],
    [heading, HELD],
    [tugging.querySelector(".open-eyes"), [OPEN_EYES]],
    [tugging.querySelector(".shut-eyes"), [SHUT_EYES]],
    ...DROPS.map(
      ({ begins, side }, which) =>
        [tugging.querySelectorAll(".sweat > i")[which] ?? null, [dropOf(begins, side)]] as const,
    ),
  ];
  return parts.flatMap(([part, moves]) =>
    part === null ? [] : moves.map(({ frames, timing }) => part.animate(frames, timing)),
  );
}
