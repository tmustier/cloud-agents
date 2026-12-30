const NIGHT = "light-dark(#7a7fb8, #565b98)";
const DAWN = "light-dark(#eda88c, #f0b39a)";
const DAY = "light-dark(#7fbbdd, #86c1e2)";
const DUSK = "light-dark(#dd8f79, #dd8f82)";

// agent-default (not a user rule): 2026-12-30 — the hours at which the sky of a day has each colour, wherever its owner is.
const SKY = [
  { hour: 0, color: NIGHT },
  { hour: 5, color: NIGHT },
  { hour: 7, color: DAWN },
  { hour: 10, color: DAY },
  { hour: 16, color: DAY },
  { hour: 19, color: DUSK },
  { hour: 21.5, color: NIGHT },
  { hour: 24, color: NIGHT },
] as const;

/** The colour of the sky at a time of day, on the reader's clock. */
export function skyAt(at: number): string {
  const date = new Date(at);
  const hour = date.getHours() + date.getMinutes() / 60;
  const after = SKY.findIndex((stop) => stop.hour > hour);
  const [from, to] = [SKY[after - 1], SKY[after]];
  if (from === undefined || to === undefined) {
    return NIGHT;
  }
  const share = Math.round(((hour - from.hour) / (to.hour - from.hour)) * 100);
  return `color-mix(in oklab, ${to.color} ${share}%, ${from.color})`;
}
