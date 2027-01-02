// A list that is let go far down is a spring, and the cloud that holds it a soft weight on top: two halves with a spring
// between them. What the two do follows from that alone, up to the top of the page, which stops the cloud, and the bar,
// which stops the list.

// agent-default (not a user rule): 2027-01-02 — how far down a list is a slingshot, and how fast a finger on its way up just scrolls.
const SLINGS_PX = 90;
const SCROLLS_PX_PER_S = 400;
const STILL_MS = 60;

// agent-default (not a user rule): 2027-01-02 — the spring of the list, whose weight is 1, and where it hits the bar, and that of the cloud; per second and in px.
const LIST = { swings: 17, damping: 0.07, rubs: 700, bounces: 0.65, hitsBar: -15 };
const CLOUD = { weight: 0.4, swings: 110, damping: 0.12, firm: 50, gives: 0.3 };
const LEAN = { swings: 15, damping: 0.14 };
const GRAVITY = 1800;
const STEP_S = 0.0005;
const LONGEST_S = 2;

// agent-default (not a user rule): 2027-01-02 — how far a drawn way may be from the reckoned one, in px, as a part of the cloud's height and in degrees.
const SLACK = { list: 0.5, foot: 0.5, tall: 0.01, turned: 0.5 };

/** All in px from where the list is at rest, and down. */
export type Shot = {
  readonly pulled: number;
  /** The cloud that holds the list, if one does, and from the top of the list to that of the page. */
  readonly cloud?: {
    readonly height: number;
    /** How far its feet are above the top of the list. */
    readonly above: number;
    readonly stretched: number;
    readonly turned: number;
    readonly room: number;
  };
};

export type Moment = {
  readonly ms: number;
  readonly list: number;
  readonly foot: number;
  readonly tall: number;
  readonly turned: number;
};

export type Flight = {
  readonly moments: ReadonlyArray<Moment>;
  /** When the cloud hits the top of the page, or a list without one the bar. */
  readonly hitsAt: number;
};

export function isSling(pulled: number, pxPerMsUp: number, msSinceMoved: number): boolean {
  const scrolls = pxPerMsUp * 1000 > SCROLLS_PX_PER_S && msSinceMoved < STILL_MS;
  return pulled >= SLINGS_PX && !scrolls;
}

export function shoot({ pulled, cloud }: Shot): Flight {
  const half = CLOUD.weight / 2;
  const height = cloud?.height ?? 1;
  const list = { at: pulled, speed: 0 };
  const foot = { at: pulled - (cloud?.above ?? 0), speed: 0 };
  const head = { at: foot.at - height * (cloud?.stretched ?? 1), speed: 0 };
  const lean = { at: cloud?.turned ?? 0, speed: 0 };
  const moments: Array<Moment> = [];
  let hitsAt: number | undefined;
  let calmSince = 0;

  const note = (seconds: number) =>
    moments.push({
      ms: Math.round(seconds * 1000),
      list: list.at,
      foot: foot.at,
      tall: (foot.at - head.at) / height,
      turned: lean.at,
    });

  for (let step = 0; step * STEP_S < LONGEST_S; step += 1) {
    const now = step * STEP_S;
    if (step % 16 === 0) {
      note(now);
    }
    list.speed +=
      (-(LIST.swings ** 2) * list.at - 2 * LIST.damping * LIST.swings * list.speed) * STEP_S;
    const rub = LIST.rubs * STEP_S;
    list.speed = Math.abs(list.speed) < rub ? 0 : list.speed - Math.sign(list.speed) * rub;
    list.at += list.speed * STEP_S;
    if (list.at < LIST.hitsBar && list.speed < 0) {
      list.at = LIST.hitsBar;
      list.speed *= -LIST.bounces;
      hitsAt ??= cloud === undefined ? now : undefined;
    }

    if (cloud !== undefined) {
      const short = height - (foot.at - head.at);
      const firm = 1 + CLOUD.firm * (short / (CLOUD.gives * height)) ** 2;
      const pushes =
        (CLOUD.swings ** 2 * short * firm) / 2 -
        CLOUD.damping * CLOUD.swings * (foot.speed - head.speed);
      foot.speed += (GRAVITY + pushes) * STEP_S;
      head.speed += (GRAVITY - pushes) * STEP_S;
      foot.at += foot.speed * STEP_S;
      head.at += head.speed * STEP_S;
      if (foot.at >= list.at) {
        if (foot.speed > list.speed) {
          const both = (foot.speed * half + list.speed) / (half + 1);
          foot.speed = both;
          list.speed = both;
        }
        foot.at = list.at;
      }
      const isAtTop = head.at < -cloud.room;
      if (isAtTop) {
        hitsAt ??= now;
        head.at = -cloud.room;
        head.speed = Math.max(0, head.speed);
      }
      const damping = isAtTop ? 1 : LEAN.damping;
      lean.speed +=
        (-(LEAN.swings ** 2) * lean.at - 2 * damping * LEAN.swings * lean.speed) * STEP_S;
      lean.at += lean.speed * STEP_S;
    }

    const isCalm = Math.abs(list.speed) < 8 && Math.abs(foot.speed) < 30 && foot.at > list.at - 0.5;
    if (!isCalm) {
      calmSince = now;
    } else if (now - calmSince > 0.06) {
      note(now);
      break;
    }
  }
  return { moments, hitsAt: Math.round((hitsAt ?? 0) * 1000) };
}

/** Leaves out the moments that a straight line between the others passes closely enough. */
export function thinned(
  moments: ReadonlyArray<Moment>,
  part: keyof typeof SLACK,
): ReadonlyArray<Moment> {
  const first = moments.at(0);
  const last = moments.at(-1);
  if (first === undefined || last === undefined) {
    return moments;
  }
  let furthest = SLACK[part];
  let split = 0;
  for (const [which, moment] of moments.entries()) {
    const way = (moment.ms - first.ms) / (last.ms - first.ms);
    const off = Math.abs(first[part] + (last[part] - first[part]) * way - moment[part]);
    if (off > furthest) {
      furthest = off;
      split = which;
    }
  }
  return split === 0
    ? [first, last]
    : [
        ...thinned(moments.slice(0, split + 1), part),
        ...thinned(moments.slice(split), part).slice(1),
      ];
}
