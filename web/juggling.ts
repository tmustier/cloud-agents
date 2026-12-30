/**
 * What a cloud at work does with its three balls: it lowers them, throws them up, juggles some rounds, sends the last
 * one high, catches it on its head and shows all three, which is how it then stays. Thomas, 31 December 2026: "cloud
 * actually catches the balls, pauses naturally, and then throws them back up", and of the stop: "should not cut to
 * it; and maybe the cloud should more obviously pose in a tada sort of manner which would justify the stop".
 *
 * Times are in twelfths of a round, places in shares of what moves: a ball, a paw, the eyes or the cloud.
 */

type Place = readonly [x: number, y: number];
type Step = readonly [at: number, place: Place, easing?: string];

/** A round: from the left paw high over to the right one, and back low over its head. */
export const ROUND: ReadonlyArray<Place> = [
  [-230.8, 61.5],
  [-169.2, -69.2],
  [-115.4, -153.8],
  [-61.5, -215.4],
  [0, -230.8],
  [61.5, -215.4],
  [115.4, -153.8],
  [169.2, -69.2],
  [230.8, 61.5],
  [115.4, -30.8],
  [0, -61.5],
  [-115.4, -30.8],
];
const IN_LEFT = 0;
const IN_RIGHT = 8;
const ON_HEAD = 10;

/** How far a paw lifts what it holds for all to see. `page.css` has a cloud that rests hold them so. */
export const SHOWN: Place = [22, -72];
/** A paw is that much wider than a ball, which so moves that much further in shares of itself. */
const PAW_TO_BALL = 22.54 / 18.31;
const BOUNCE = "cubic-bezier(0.34, 1.56, 0.64, 1)";

const LOWERS = 2;
const THROWS = 4;
const ENDS = 12;
/** When, in the end, the last ball lands on its head and it shows them. */
const LANDS = 9;
const SETTLED = 11.5;

const round = (at: number): Place => ROUND[((at % 12) + 12) % 12] ?? [0, 0];
const shown = (side: -1 | 1): Place => [side * SHOWN[0], SHOWN[1]];
const held = (at: number, side: -1 | 1): Place => {
  const [x, y] = round(at);
  return [x + side * SHOWN[0] * PAW_TO_BALL, y + SHOWN[1] * PAW_TO_BALL];
};

/** The last ball's way from the right paw up over its head and down onto it. */
const HIGH: ReadonlyArray<Place> = [
  [195, -75],
  [160, -180],
  [125, -260],
  [95, -315],
  [70, -345],
  [50, -345],
  [30, -300],
  [12, -200],
];

/** Where the eyes of a cloud in the sky look as a round goes by. */
const WATCHES: ReadonlyArray<Step> = [
  [0, [1.4, -8.3]],
  [2, [8.5, -3.3]],
  [4, [7, 5]],
  [6, [-1.4, 8.3]],
  [8, [-8.5, 3.3]],
  [10, [-5.6, -5]],
];

/** A keyframe of the Web Animations API. */
export type Frame = {
  offset: number;
  easing?: string;
  translate?: string;
  scale?: string;
  transform?: string;
};

export type Act = {
  /** How many twelfths of a round it takes. */
  long: number;
  /** When it shows its balls. */
  shows: number;
  balls: readonly [Array<Frame>, Array<Frame>, Array<Frame>];
  paws: readonly [Array<Frame>, Array<Frame>];
  eyes: Array<Frame>;
  body: Array<Frame>;
};

/** The way of each part through an act of so many rounds. */
export function actOf(rounds: number): Act {
  const juggles = LOWERS + THROWS;
  const ends = juggles + 12 * rounds;
  const long = ends + ENDS;
  const frames = (
    steps: ReadonlyArray<Step>,
    property: "translate" | "scale" | "transform",
  ): Array<Frame> =>
    steps.map(([at, [x, y], easing]) => ({
      offset: at / long,
      [property]:
        property === "translate"
          ? `${x}% ${y}%`
          : property === "scale"
            ? `${x} ${y}`
            : `translate(${x}%, ${y}%)`,
      ...(easing !== undefined && { easing }),
    }));
  const around = (from: number, since: number, steps: number): Array<Step> =>
    Array.from({ length: steps }, (_, step) => [since + step + 1, round(from + step + 1)]);
  const lifted = (at: number, side: -1 | 1): Array<Step> => {
    const [x, y] = held(at, side);
    return [
      [ends + LANDS, round(at), BOUNCE],
      [ends + SETTLED, [x, y]],
      [long, [x, y]],
    ];
  };

  const first: Array<Step> = [
    [0, held(IN_LEFT, -1), "ease-in-out"],
    [LOWERS, round(IN_LEFT)],
    ...around(IN_LEFT, LOWERS, THROWS + 12 * rounds + 2),
    [ends + 3, round(IN_RIGHT - 1), "ease-out"],
    [ends + 4, round(IN_RIGHT)],
    ...lifted(IN_RIGHT, 1),
  ];
  const second: Array<Step> = [
    [0, held(IN_RIGHT, 1), "ease-in-out"],
    [LOWERS, round(IN_RIGHT)],
    [juggles, round(IN_RIGHT)],
    ...around(IN_RIGHT, juggles, 12 * rounds),
    ...HIGH.map((place, step): Step => [ends + step + 1, place]),
    [ends + LANDS, round(ON_HEAD), "ease-out"],
    [ends + 10.25, [0, -115], "ease-in"],
    [ends + SETTLED, round(ON_HEAD)],
    [long, round(ON_HEAD)],
  ];
  const third: Array<Step> = [
    [0, round(ON_HEAD)],
    [LOWERS, round(ON_HEAD)],
    [LOWERS + 1, round(ON_HEAD + 1)],
    [LOWERS + 2, round(IN_LEFT)],
    [juggles, round(IN_LEFT)],
    ...around(IN_LEFT, juggles, 12 * rounds),
    ...lifted(IN_LEFT, -1),
  ];

  const tosses = (since: number, times: number): Array<Step> =>
    Array.from({ length: times }, (_, time): Array<Step> => {
      const from = since + time * 6;
      return [
        [from, [0, 0], "ease-in-out"],
        [from + 3, [0, -37.5], "ease-in-out"],
      ];
    }).flat();
  const raised = (side: -1 | 1): Array<Step> => [
    [ends + LANDS, [0, 0], BOUNCE],
    [ends + SETTLED, shown(side)],
    [long, shown(side)],
  ];
  const left: Array<Step> = [
    [0, shown(-1), "ease-in-out"],
    [LOWERS, [0, 0], "ease-out"],
    [LOWERS + 1.2, [0, -37.5], "ease-in-out"],
    [LOWERS + 2.5, [0, 0]],
    ...tosses(juggles, 2 * rounds),
    [ends, [0, 0]],
    ...raised(-1),
  ];
  const right: Array<Step> = [
    [0, shown(1), "ease-in-out"],
    [LOWERS, [0, 0]],
    ...tosses(juggles + 3, 2 * rounds - 1),
    [ends - 3, [0, 0]],
    [ends, [0, 0], "ease-out"],
    [ends + 1.2, [0, -70], "ease-in-out"],
    [ends + 3, [0, 0]],
    [ends + 4, [0, 0], "ease-out"],
    [ends + 4.6, [0, 14], "ease-in-out"],
    [ends + 6, [0, 0]],
    ...raised(1),
  ];

  const eyes: Array<Step> = [
    [0, [0, 0]],
    [juggles, [0, 0]],
    ...Array.from({ length: rounds }, (_, time) =>
      WATCHES.map(([at, place]): Step => [juggles + 12 * time + at, place]),
    ).flat(),
    [ends, [1.4, -8.3], "ease-out"],
    [ends + 3, [3, -13], "ease-in-out"],
    [ends + 7, [0, -13], "ease-in"],
    [ends + LANDS, [0, 0]],
    [long, [0, 0]],
  ];
  const body: Array<Step> = [
    [0, [1, 1], "ease-out"],
    [1.5, [1.05, 0.93], "ease-in-out"],
    [2.5, [0.97, 1.04], "ease-out"],
    [4, [1, 1]],
    [ends + LANDS, [1, 1], "ease-out"],
    [ends + 9.6, [1.08, 0.88], "ease-in-out"],
    [ends + 10.6, [0.95, 1.07], "ease-out"],
    [ends + SETTLED, [1, 1]],
    [long, [1, 1]],
  ];

  return {
    long,
    shows: ends + LANDS,
    balls: [frames(first, "translate"), frames(second, "translate"), frames(third, "translate")],
    paws: [frames(left, "translate"), frames(right, "translate")],
    eyes: frames(eyes, "transform"),
    body: frames(body, "scale"),
  };
}

/** Where the balls of a cloud that rests are, in the order of `actOf`'s. */
export const RESTING: readonly [Place, Place, Place] = [
  held(IN_LEFT, -1),
  held(IN_RIGHT, 1),
  round(ON_HEAD),
];
