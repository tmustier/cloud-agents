/** The cloud's tug of war with a finger: it digs in once and then pulls without a rest, all its parts on the same clock. */

// agent-default (not a user rule): 2027-01-01 — how long it takes from its first grip to pulling with all it has, and after how long its trembling, its swelling and its sweat come round again.
const DIGS_IN_MS = 440;
const ROUND_MS = 2100;
const FRAME_MS = 1000 / 60;
const DEGREES = 2 * Math.PI;

type Way = ReadonlyArray<readonly [at: number, value: number]>;

/** How hard it pulls as it digs in: 1 is as hard as it does from then on. */
const DIGS_IN: Way = [
  [0, 0],
  [0.3, -0.3],
  [0.82, 1.08],
  [1, 1],
];
/** How much harder it pulls in the middle of a round. */
const SWELLS = 0.25;
/** When in digging in it squeezes its eyes shut. */
const SHUTS = { at: 0.24, takes: 0.18 };
/** How many times it trembles in a round: two that don't go together, so that no round of it is seen. */
const TREMORS = [19, 31] as const;
/** When in a round each drop of sweat flies off. */
const DROPS = [0.04, 0.15, 0.52, 0.63];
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

/** How hard it pulls at a time, which is less than 0 while it digs in. */
const pullAt = (ms: number) =>
  ms < 0
    ? on(DIGS_IN, 1 + ms / DIGS_IN_MS)
    : 1 + (SWELLS * (1 - Math.cos((DEGREES * ms) / ROUND_MS))) / 2;

const tremorAt = (ms: number, turn: number) =>
  within(pullAt(ms)) *
  TREMORS.reduce(
    (sum, times, one) => sum + Math.sin(DEGREES * ((times * ms) / ROUND_MS + turn * one)) / 2,
    0,
  );

type Frames = Array<Keyframe>;
/** What a part does as the cloud digs in, and what it then does over and over. */
type Motion = { readonly digsIn?: Frames; readonly pulls?: Frames };

function framesOf(from: number, to: number, at: (ms: number) => Keyframe): Frames {
  const steps = Math.round((to - from) / FRAME_MS);
  return Array.from({ length: steps + 1 }, (_, step) => at(mix(from, to, step / steps)));
}

const motionOf = (at: (ms: number) => Keyframe): Motion => ({
  digsIn: framesOf(-DIGS_IN_MS, 0, at),
  pulls: framesOf(0, ROUND_MS, at),
});

/** It leans back and gets a little taller and slimmer, always as the same cloud. */
const BODY = motionOf((ms) => {
  const pull = pullAt(ms);
  const turned = 7 * pull + 0.8 * tremorAt(ms, 0);
  return {
    transform: `translateX(${(0.5 * tremorAt(ms, 0.3)).toFixed(2)}px) rotate(${turned.toFixed(2)}deg) scale(${(1 - 0.03 * pull).toFixed(4)}, ${(1 + 0.07 * pull).toFixed(4)})`,
  };
});

/** What it holds comes up with its paws. */
const HELD = motionOf((ms) => {
  const up = 7 * Math.max(0, pullAt(ms)) + 0.35 * tremorAt(ms, 0.6);
  return { transform: `translateY(${(-up).toFixed(2)}px)` };
});

/** Its open eyes close, and give way at once to those squeezed shut, which stay so for as long as it pulls. */
const GIVE_WAY = SHUTS.at + SHUTS.takes / 2;
const OPEN_EYES: Motion = {
  digsIn: [
    { offset: 0, opacity: 1, transform: "none" },
    { offset: SHUTS.at, opacity: 1, transform: "none", easing: "ease-in" },
    { offset: GIVE_WAY, opacity: 1, transform: "scaleY(0.15)" },
    { offset: GIVE_WAY, opacity: 0, transform: "scaleY(0.15)" },
    { offset: 1, opacity: 0, transform: "scaleY(0.15)" },
  ],
};
const SHUT_EYES: Motion = {
  digsIn: [
    { offset: 0, opacity: 0, transform: "scale(0.6)" },
    { offset: GIVE_WAY, opacity: 0, transform: "scale(0.6)" },
    { offset: GIVE_WAY, opacity: 1, transform: "scale(0.6)", easing: "ease-out" },
    { offset: SHUTS.at + SHUTS.takes, opacity: 1, transform: "none" },
    { offset: 1, opacity: 1, transform: "none" },
  ],
};

const dropOf = (begins: number, side: number): Motion => ({
  pulls: framesOf(0, ROUND_MS, (ms) => {
    const way = within((ms / ROUND_MS - begins) / DROP_LASTS);
    const x = side * 24 * way;
    const y = -34 * way + 52 * way * way;
    const size = smooth(within(way * 5));
    // Its tip, the top left corner, trails behind it.
    const turned = (Math.atan2(34 - 104 * way, -24 * side) * 180) / Math.PI + 135;
    return {
      opacity: way === 0 || way === 1 ? 0 : Number((1 - within((way - 0.6) / 0.4)).toFixed(2)),
      transform: `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px) rotate(${turned.toFixed(0)}deg) scale(${size.toFixed(2)})`,
    };
  }),
});

/** Has all parts of `tugging` and the heading it holds pull until the returned animations are cancelled. */
export function heave(tugging: HTMLElement, heading: HTMLElement | null): Array<Animation> {
  const parts: ReadonlyArray<readonly [Element | null, Motion]> = [
    [tugging.querySelector(".heaves"), BODY],
    [tugging.querySelector(".hauls"), HELD],
    [heading, HELD],
    [tugging.querySelector(".open-eyes"), OPEN_EYES],
    [tugging.querySelector(".shut-eyes"), SHUT_EYES],
    ...[...tugging.querySelectorAll(".sweat > i")].map(
      (drop, which) =>
        [drop, dropOf(DROPS[which] ?? 0, which < DROPS.length / 2 ? 1 : -1)] as const,
    ),
  ];
  return parts.flatMap(([part, { digsIn, pulls }]) => [
    ...(part !== null && digsIn !== undefined
      ? [part.animate(digsIn, { duration: DIGS_IN_MS, fill: "forwards" })]
      : []),
    ...(part !== null && pulls !== undefined
      ? [part.animate(pulls, { duration: ROUND_MS, delay: DIGS_IN_MS, iterations: Infinity })]
      : []),
  ]);
}
