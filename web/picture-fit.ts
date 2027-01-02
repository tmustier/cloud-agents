export type Box = { width: number; height: number };
export type Fit = "whole" | "down" | "wide" | "across";

// agent-default (not a user rule): 2026-12-29 — a picture that would take less than this share of the width when shown whole is scrolled instead.
const LEAST_WIDTH = 0.55;
/** As wide as `.large[data-fit="down"]` in `page.css` lets a picture get. */
export const COLUMN = 560;

/** How a picture is laid out to be larger than when all of it shows; undefined where the whole takes all of the room. */
export function filling(ratio: number, { width, height }: Box): Exclude<Fit, "whole"> | undefined {
  const whole = ratio * height;
  if (Math.abs(whole - width) < 1) {
    return undefined;
  }
  return whole > width ? "across" : whole < Math.min(width, COLUMN) - 1 ? "down" : "wide";
}

/** Whether it starts out that way: a long picture shown whole is a strip that nobody can make out. */
export const startsFilled = (ratio: number, room: Box): boolean =>
  filling(ratio, room) === "down" && ratio * room.height < room.width * LEAST_WIDTH;
