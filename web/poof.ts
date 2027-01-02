import { HEART, PUFFS } from "../src/cloud-shape.ts";
import { draw } from "./drawn.ts";
import type { Point } from "./drawn.ts";

// agent-default (not a user rule): 2027-01-02 — how fast the puffs of a cloud burst apart and the air slows them, when they are drawn back in, one after the other, and how small they are when far out; in px and seconds.
const BURST = { least: 260, perPx: 22, aloft: 0.3, slowed: 5, bounces: 0.7 };
const GATHERS = { after: 0.34, apart: 0.04, pulls: 20, grows: 0.14 };
const SHRINKS = { to: 0.62, over: 70 };
const LASTS_S = 1;
const STEP_S = 0.001;

const PX = 84 / 71;

/** The room around the middle of a cloud, in px of a cloud that is 84 px wide. */
export type Room = {
  readonly left: number;
  readonly right: number;
  readonly up: number;
  readonly down: number;
};

export type Puff = {
  readonly x: ReadonlyArray<Point>;
  readonly y: ReadonlyArray<Point>;
  readonly size: ReadonlyArray<Point>;
};

const goesOut = (at: number, least: number, most: number, speed: number) =>
  (at < least && speed < 0) || (at > most && speed > 0);

const kept = (at: number, least: number, most: number) => Math.max(least, Math.min(most, at));

/** Where each puff goes from its place in the cloud, and back to it. */
export function burst(force: number, room: Room): ReadonlyArray<Puff> {
  const leftFirst = PUFFS.map(({ cx }, which) => ({ which, out: cx }))
    .toSorted((one, other) => one.out - other.out)
    .map(({ which }) => which);
  return PUFFS.map(({ cx, cy, r }, which) => {
    const seat = { x: (cx - HEART.cx) * PX, y: (cy - HEART.cy) * PX };
    const radius = r * PX * SHRINKS.to;
    const speed = (BURST.least + Math.abs(seat.x) * BURST.perPx) * force;
    const puff = { x: 0, y: 0, vx: Math.sign(seat.x) * speed, vy: 0 };
    puff.vy = Math.sign(seat.y) * speed * BURST.aloft;
    const drawnInAt = GATHERS.after + leftFirst.indexOf(which) * GATHERS.apart;
    const [x, y, size]: [Array<Point>, Array<Point>, Array<Point>] = [[], [], []];
    for (let step = 0; step * STEP_S <= LASTS_S; step += 1) {
      const now = step * STEP_S;
      if (step % 16 === 0) {
        const ms = now * 1000;
        const isLast = (step + 16) * STEP_S > LASTS_S;
        const far = Math.min(1, Math.hypot(puff.x, puff.y) / SHRINKS.over);
        x.push({ ms, at: isLast ? 0 : puff.x });
        y.push({ ms, at: isLast ? 0 : puff.y });
        size.push({ ms, at: isLast ? 1 : 1 - (1 - SHRINKS.to) * far });
      }
      const drawn = kept((now - drawnInAt) / GATHERS.grows, 0, 1);
      const pulls = GATHERS.pulls * drawn;
      const slows = BURST.slowed * (1 - drawn) + 2 * pulls;
      puff.vx += (-pulls * pulls * puff.x - slows * puff.vx) * STEP_S;
      puff.vy += (-pulls * pulls * puff.y - slows * puff.vy) * STEP_S;
      const next = { x: puff.x + puff.vx * STEP_S, y: puff.y + puff.vy * STEP_S };
      if (goesOut(seat.x + next.x, radius - room.left, room.right - radius, puff.vx)) {
        puff.vx *= -BURST.bounces;
        next.x = puff.x;
      }
      if (goesOut(seat.y + next.y, radius - room.up, room.down - radius, puff.vy)) {
        puff.vy *= -BURST.bounces;
        next.y = puff.y;
      }
      puff.x = next.x;
      puff.y = next.y;
    }
    return { x, y, size };
  });
}

/** Draws the burst of a cloud that is hit after `delay`. What is returned ends as the last puff is back. */
export function poof(
  puffs: ReadonlyArray<Element>,
  force: number,
  room: Room,
  delay: number,
): Animation | undefined {
  const timing: KeyframeAnimationOptions = { delay };
  let last: Animation | undefined;
  for (const [which, { x, y, size }] of burst(force, room).entries()) {
    const puff = puffs[which];
    const inside = puff?.firstElementChild;
    if (!puff || !inside) {
      continue;
    }
    draw(
      puff,
      x,
      { from: { translate: "0 0" }, to: { translate: "100px 0" }, span: [0, 100], slack: 0.5 },
      timing,
    );
    draw(
      inside,
      size,
      { from: { scale: "0.5" }, to: { scale: "1" }, span: [0.5, 1], slack: 0.01 },
      timing,
    );
    last = draw(
      puff,
      y,
      {
        from: { transform: "none" },
        to: { transform: "translateY(100px)" },
        span: [0, 100],
        slack: 0.5,
      },
      timing,
    );
  }
  return last;
}
