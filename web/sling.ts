// agent-default (not a user rule): 2027-01-02 — how far down a list shoots up when it is let go and how far down it does so the hardest, how fast a finger on its way up just scrolls, and how long the list, the flight, the time it is but a glint and the way back take.
const SLINGS_PX = 90;
const HARDEST_PX = 160;
const SCROLLS_PX_PER_MS = 0.4;
const STILL_MS = 60;
const SNAPS_MS = 520;
const HITS_AT = 0.24;
const FLIES_MS = 520;
const AWAY_MS = { least: 200, more: 200 };
const RETURNS_MS = 1500;

const LANDS_AT = 0.17;
const LEAPS_AT = 0.5;
const HOME_AT = 0.66;
const MIDDLE_PX = 35.5;
const ROOM_PX = 40;

const down = (px: number) => `translateY(${px.toFixed(1)}px)`;

const posed = (turned: number, wide = 1, tall = 1) =>
  `translateY(${-MIDDLE_PX}px) rotate(${turned}deg) translateY(${MIDDLE_PX}px) scale(${wide}, ${tall})`;

/** From 0 to 1, or undefined for a list that isn't far enough down or that the finger was scrolling back up. */
export function forceOf(
  pulled: number,
  pxPerMsUp: number,
  msSinceMoved: number,
): number | undefined {
  const scrolls = pxPerMsUp > SCROLLS_PX_PER_MS && msSinceMoved < STILL_MS;
  if (pulled < SLINGS_PX || scrolls) {
    return undefined;
  }
  return Math.min(1, (pulled - SLINGS_PX) / (HARDEST_PX - SLINGS_PX));
}

export function snapUp(list: HTMLElement, from: number, force: number): () => void {
  const past = 14 + 12 * force;
  list.style.marginBlockEnd = `${-ROOM_PX}px`;
  const animation = list.animate(
    [
      { transform: down(from), easing: "cubic-bezier(0.3, 0.25, 0.75, 0.75)" },
      { transform: down(0), offset: HITS_AT, easing: "cubic-bezier(0.39, 0.575, 0.565, 1)" },
      { transform: down(-past), offset: 0.42, easing: "ease-in-out" },
      { transform: down(past * 0.35), offset: 0.7, easing: "ease-in-out" },
      { transform: down(0) },
    ],
    SNAPS_MS,
  );
  const clear = () => {
    list.style.marginBlockEnd = "";
  };
  animation.addEventListener("finish", clear);
  return () => {
    animation.cancel();
    clear();
  };
}

const turnsOf = (force: number) => (force < 0.5 ? 360 : 720);

/** Head over heels into the distance: along with the list it holds, or from the bar once the list hits that. */
export function flyOff(
  cloud: Element,
  body: Element,
  eyes: Element | null,
  way: {
    readonly pose: string;
    readonly from: string;
    readonly to: string;
    readonly holds: boolean;
  },
  force: number,
): Animation {
  const timing: KeyframeAnimationOptions = {
    duration: FLIES_MS,
    delay: way.holds ? 0 : SNAPS_MS * HITS_AT * 0.8,
    fill: "both",
  };
  const starts = 0.16;
  eyes?.animate([{ scale: "1" }, { scale: "1.45", offset: starts }, { scale: "1.45" }], timing);
  body.animate(
    [
      { transform: way.pose, easing: "ease-out" },
      {
        transform: way.holds ? posed(0, 0.92, 1.1) : posed(0, 1.15, 0.82),
        offset: starts,
      },
      { transform: posed(turnsOf(force)) },
    ],
    timing,
  );
  return cloud.animate(
    [{ transform: way.from, easing: "cubic-bezier(0.4, 0.45, 0.75, 0.95)" }, { transform: way.to }],
    timing,
  );
}

/** Head over heels onto the heading, which it bounces off, and up into the bar, where it sways until its head is clear. */
export function tumbleHome(
  cloud: Element,
  body: Element,
  glint: Element | null,
  heading: Element | null,
  way: { readonly from: string; readonly heading: string; readonly to: string },
  force: number,
): Animation {
  const away = AWAY_MS.least + AWAY_MS.more * force;
  const timing: KeyframeAnimationOptions = { duration: RETURNS_MS, delay: away, fill: "both" };
  glint?.animate(
    [
      { opacity: 1, transform: "rotate(-30deg) scale(0)", easing: "ease-out" },
      { opacity: 1, transform: "rotate(10deg) scale(1)", offset: 0.4, easing: "ease-in" },
      { opacity: 1, transform: "rotate(50deg) scale(0)" },
    ],
    away,
  );
  heading?.animate(
    [
      { transform: "none" },
      { transform: "none", offset: LANDS_AT, easing: "ease-out" },
      { transform: down(7), offset: LANDS_AT + 0.04, easing: "ease-in-out" },
      { transform: down(-2), offset: LANDS_AT + 0.11, easing: "ease-in-out" },
      { transform: "none", offset: LANDS_AT + 0.2 },
      { transform: "none" },
    ],
    { ...timing, fill: "none" },
  );
  body.animate(
    [
      { transform: posed(turnsOf(force), 0.95, 1.06) },
      { transform: posed(0, 0.95, 1.06), offset: LANDS_AT, easing: "ease-out" },
      { transform: posed(0, 1.16, 0.8), offset: LANDS_AT + 0.04, easing: "ease-in-out" },
      { transform: posed(-9, 0.97, 1.04), offset: 0.3, easing: "ease-in-out" },
      { transform: posed(9), offset: 0.41, easing: "ease-in-out" },
      { transform: posed(0, 1.1, 0.88), offset: LEAPS_AT, easing: "ease-out" },
      { transform: posed(0, 0.92, 1.1), offset: 0.56, easing: "ease-in-out" },
      { transform: posed(0, 1.1, 0.88), offset: HOME_AT + 0.02, easing: "ease-in-out" },
      { transform: posed(-10), offset: 0.77, easing: "ease-in-out" },
      { transform: posed(7), offset: 0.88, easing: "ease-in-out" },
      { transform: posed(0) },
    ],
    timing,
  );
  return cloud.animate(
    [
      { transform: way.from, easing: "cubic-bezier(0.5, 0.2, 0.9, 0.8)" },
      { transform: way.heading, offset: LANDS_AT },
      { transform: way.heading, offset: LEAPS_AT, easing: "cubic-bezier(0.2, 0.7, 0.4, 1)" },
      { transform: way.to, offset: HOME_AT },
      { transform: way.to },
    ],
    timing,
  );
}
