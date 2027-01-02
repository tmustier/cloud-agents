// Only iOS moves content that a finger pulls past the end of a scroller, so the list is lifted as a whole, and the
// finger's hold is ended once the list reaches its place or is released.

// agent-default (not a user rule): 2027-01-02 — how fast it comes up, when that begins and after how long it is that fast, and how long it takes to its place once it is let go.
const PX_PER_S = 45;
const BEGINS_MS = 440;
const GATHERS_MS = 400;
const SPRINGS_MS = 450;
// How much of a pull is left this many milliseconds after release, measured on an iPhone, which springs it back until the page animates it.
export const leftAfter = (ms: number) => Math.exp(-0.0094 * ms);

const upBy = (px: number): Keyframe => ({ transform: `translateY(${(-px).toFixed(1)}px)` });

export type Haul = {
  readonly lifted: () => number;
  readonly stop: () => void;
};

export function haul(list: HTMLElement): Haul {
  const most = list.clientHeight / 2;
  const gathers = (PX_PER_S * GATHERS_MS) / 2000;
  const steady = ((most - gathers) / PX_PER_S) * 1000;
  const stood = list.querySelector<HTMLElement>(".threads")?.offsetHeight;
  if (stood !== undefined) {
    list.style.setProperty("--stood", `${stood}px`);
  }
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
      list.style.removeProperty("--stood");
    },
  };
}

// iOS cancels a pull when its list stops scrolling, even while the finger stays down.
export function wrest(list: HTMLElement): void {
  list.style.overflowY = "hidden";
  list.scrollTop = 0;
  requestAnimationFrame(() =>
    requestAnimationFrame(() => {
      list.style.overflowY = "";
    }),
  );
}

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
