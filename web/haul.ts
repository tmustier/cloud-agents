/**
 * The list as the cloud hauls it back up against a finger that holds it down. Only iOS moves what a finger pulls past its
 * end, so the list is lifted as a whole; and as it gets to its place, or is let go, it is taken out of the finger's hands.
 */

// agent-default (not a user rule): 2027-01-02 — how fast it comes up, when that begins and after how long it is that fast, and how long it takes to its place once it is let go.
const PX_PER_S = 45;
const BEGINS_MS = 440;
const GATHERS_MS = 400;
const SPRINGS_MS = 450;
/** What is left of a pull so many milliseconds after an iPhone is let go, as measured on one: it springs up by itself until the page takes over. */
const leftAfter = (ms: number) => Math.exp(-0.0094 * ms);

const upBy = (px: number): Keyframe => ({ transform: `translateY(${(-px).toFixed(1)}px)` });

export type Haul = {
  /** How far up the list is by now. */
  readonly lifted: () => number;
  /** Leaves the list where it is without the lift. */
  readonly stop: () => void;
};

export function haul(list: HTMLElement): Haul {
  const most = list.clientHeight / 2;
  const gathers = (PX_PER_S * GATHERS_MS) / 2000;
  const steady = ((most - gathers) / PX_PER_S) * 1000;
  // What comes up from under the edge of the screen.
  list.style.marginBlockEnd = `${-most}px`;
  const animation = list.animate(
    [
      { ...upBy(0), easing: "cubic-bezier(0.333, 0, 0.667, 0.333)" },
      { ...upBy(gathers), offset: GATHERS_MS / (GATHERS_MS + steady) },
      upBy(most),
    ],
    { duration: GATHERS_MS + steady, delay: BEGINS_MS, fill: "forwards" },
  );
  return {
    lifted: () => {
      const ms = Number(animation.currentTime ?? 0) - BEGINS_MS;
      if (ms <= 0) {
        return 0;
      }
      return ms < GATHERS_MS
        ? gathers * (ms / GATHERS_MS) ** 2
        : Math.min(most, gathers + (PX_PER_S * (ms - GATHERS_MS)) / 1000);
    },
    stop: () => {
      animation.cancel();
      list.style.marginBlockEnd = "";
    },
  };
}

/** Ends a finger's hold of a list that is pulled down, also while the finger stays: iOS drops a pull as its list stops scrolling. */
export function wrest(list: HTMLElement): void {
  list.style.overflowY = "hidden";
  list.scrollTop = 0;
  requestAnimationFrame(() =>
    requestAnimationFrame(() => {
      list.style.overflowY = "";
    }),
  );
}

/** Has a list that was let go `since` so many milliseconds spring to its place from `pulled`, of which the cloud had won `lifted`. */
export function springUp(list: HTMLElement, pulled: number, lifted: number, since: number): void {
  const from = pulled * leftAfter(since) - lifted;
  wrest(list);
  if (from > 0) {
    list.animate([{ transform: `translateY(${from.toFixed(1)}px)` }, { transform: "none" }], {
      duration: SPRINGS_MS,
      easing: "cubic-bezier(0.2, 0.75, 0.3, 1)",
    });
  }
}
