import { elementOf, SLOP } from "./swipe.ts";

type Point = { x: number; y: number };
type Flyer = {
  element: HTMLElement;
  balls: HTMLElement | null;
  /** The middle of where it belongs, and how far from there it is. */
  home: Point;
  radius: number;
  at: Point;
  /** In pixels per second. */
  speed: Point;
  /** How far its balls are behind it. */
  behind: Point;
  lean: number;
};
type Press = { flyer: Flyer; pointer: number; from: Point; grabbed: Point; trail: Array<Trace> };
type Trace = Point & { ms: number };
type Big = { middle: Point; radius: number; eyes: HTMLElement | null };

// agent-default (not a user rule): 2026-12-30 — how a cloud flies once it is let go: how strongly it is drawn home, how fast it loses speed, also as it lands, what is left of its speed after it hits something, and the most it has.
const PULL = 15;
const DRAG = 2.2;
const LANDING = { px: 30, speed: 140, drag: 7 };
const BOUNCE = 0.8;
const FASTEST = 2600;
// agent-default (not a user rule): 2026-12-30 — over how long before it lets go a finger's speed is taken.
const SPEED_MS = 60;
// agent-default (not a user rule): 2026-12-30 — how near home and how slow a cloud is at rest.
const NEAR_PX = 0.4;
const SLOW = 5;
const BIG_REST_MS = 350;
const LONGEST_STEP_S = 0.032;

const within = (value: number, most: number) => Math.min(most, Math.max(-most, value));

/**
 * Lets the clouds in the sky be picked up and thrown. They bounce off its edges, each other and the big cloud, and float
 * home. It asks for frames only while one of them is in a hand or on its way.
 */
export class SkyMotion {
  readonly #sky: HTMLElement;
  readonly #big: () => HTMLElement | null;
  readonly #onBump: () => void;
  readonly #over = new AbortController();
  #flyers: Array<Flyer> = [];
  #origin: Point = { x: 0, y: 0 };
  #size: Point = { x: 0, y: 0 };
  #bigAt: Big | undefined;
  #bumpedAt = 0;
  #press: Press | undefined;
  #thrown: Flyer | undefined;
  #wasDragged = false;
  #frame: number | undefined;
  #before = 0;

  constructor(sky: HTMLElement, big: () => HTMLElement | null, onBump: () => void) {
    this.#sky = sky;
    this.#big = big;
    this.#onBump = onBump;
    const { signal } = this.#over;
    sky.addEventListener("pointerdown", this.#down, { signal });
    window.addEventListener("pointermove", this.#move, { signal, passive: true });
    window.addEventListener("pointerup", this.#up, { signal });
    window.addEventListener("pointercancel", this.#up, { signal });
    sky.addEventListener("lostpointercapture", this.#up, { signal });
    window.addEventListener("blur", this.#blur, { signal });
    // The click that follows a drag is no tap.
    sky.addEventListener("click", this.#click, { signal, capture: true });
  }

  stop(): void {
    this.#over.abort();
    if (this.#press !== undefined) {
      delete this.#press.flyer.element.dataset["held"];
      this.#press = undefined;
    }
    this.#rest();
  }

  /** Scatters the clouds outward from `origin` (in viewport pixels), stronger for larger `power` (0–1). */
  gust(origin: Point, power: number): void {
    this.#measure();
    if (this.#flyers.length === 0) {
      return;
    }
    const from = { x: origin.x - this.#origin.x, y: origin.y - this.#origin.y };
    for (const flyer of this.#flyers) {
      if (this.#isHeld(flyer)) {
        continue;
      }
      const away = {
        x: flyer.home.x + flyer.at.x - from.x,
        y: flyer.home.y + flyer.at.y - from.y,
      };
      const far = Math.hypot(away.x, away.y) || 1;
      const reach = Math.min(1, Math.max(0.35, 1 - far / 480));
      const push = (280 + 560 * power) * reach;
      flyer.speed.x = within(flyer.speed.x + (away.x / far) * push, FASTEST);
      flyer.speed.y = within(flyer.speed.y + (away.y / far) * push - 140 * power, FASTEST);
    }
    this.#run();
  }

  readonly #click = (event: MouseEvent) => {
    if (this.#wasDragged) {
      event.stopPropagation();
      event.preventDefault();
    }
  };

  readonly #down = (event: PointerEvent) => {
    const target = elementOf(event.target)?.closest(".flyer") ?? null;
    if (target === null || event.button !== 0 || this.#press !== undefined) {
      return;
    }
    this.#wasDragged = false;
    this.#measure();
    const flyer = this.#flyers.find(({ element }) => element === target);
    if (flyer === undefined) {
      return;
    }
    const from = { x: event.clientX, y: event.clientY };
    this.#press = {
      flyer,
      pointer: event.pointerId,
      from,
      grabbed: { ...flyer.at },
      trail: [{ ...from, ms: event.timeStamp }],
    };
  };

  readonly #move = (event: PointerEvent) => {
    const press = this.#press;
    if (press === undefined || event.pointerId !== press.pointer) {
      return;
    }
    const { flyer, from, grabbed } = press;
    const by = { x: event.clientX - from.x, y: event.clientY - from.y };
    if (!this.#wasDragged) {
      if (Math.hypot(by.x, by.y) < SLOP) {
        return;
      }
      this.#wasDragged = true;
      this.#thrown = flyer;
      flyer.element.setPointerCapture(event.pointerId);
      flyer.element.dataset["held"] = "";
    }
    press.trail = [
      ...press.trail.filter(({ ms }) => event.timeStamp - ms < SPEED_MS),
      { x: event.clientX, y: event.clientY, ms: event.timeStamp },
    ];
    flyer.at = { x: grabbed.x + by.x, y: grabbed.y + by.y };
    this.#run();
  };

  readonly #blur = () => {
    const press = this.#press;
    if (press === undefined) {
      return;
    }
    this.#press = undefined;
    delete press.flyer.element.dataset["held"];
    if (this.#wasDragged) {
      press.flyer.speed = { x: 0, y: 0 };
      this.#run();
    } else if (this.#frame === undefined) {
      this.#rest();
    }
  };

  readonly #up = (event: PointerEvent) => {
    const press = this.#press;
    if (press === undefined || event.pointerId !== press.pointer) {
      return;
    }
    // Transferring implicit touch capture from a child (e.g. .busy) onto .flyer bubbles lostpointercapture to sky.
    if (event.type === "lostpointercapture" && event.target !== press.flyer.element) {
      return;
    }
    this.#press = undefined;
    delete press.flyer.element.dataset["held"];
    if (this.#wasDragged) {
      const first = press.trail.find(({ ms }) => event.timeStamp - ms < SPEED_MS);
      const seconds = Math.max(event.timeStamp - (first?.ms ?? 0), 8) / 1000;
      const speedOf = (now: number, then: number) => within((now - then) / seconds, FASTEST);
      const isCancelled = event.type === "pointercancel" || event.type === "lostpointercapture";
      press.flyer.speed =
        first === undefined || isCancelled
          ? { x: 0, y: 0 }
          : { x: speedOf(event.clientX, first.x), y: speedOf(event.clientY, first.y) };
      this.#run();
    } else if (this.#frame === undefined) {
      this.#rest();
    }
  };

  /** Reads where all are, so that no frame has to. */
  #measure(): void {
    const { left, top, width, height } = this.#sky.getBoundingClientRect();
    this.#origin = { x: left, y: top };
    this.#size = { x: width, y: height };
    this.#flyers = [...this.#sky.querySelectorAll<HTMLElement>(".flyer")].map((element) => {
      const before = this.#flyers.find((one) => one.element === element);
      const cloud = element.querySelector<HTMLElement>(".busy");
      const radius = (cloud?.offsetWidth ?? 0) / 2;
      return {
        element,
        balls: element.querySelector<HTMLElement>(".balls"),
        home: {
          x: element.offsetLeft + element.offsetWidth / 2,
          y: element.offsetTop + (cloud?.offsetTop ?? 0) + (cloud?.offsetHeight ?? 0) / 2,
        },
        radius,
        at: before?.at ?? { x: 0, y: 0 },
        speed: before?.speed ?? { x: 0, y: 0 },
        behind: before?.behind ?? { x: 0, y: 0 },
        lean: before?.lean ?? 0,
      };
    });
    const hero = this.#big();
    const big = hero?.getBoundingClientRect();
    this.#bigAt = big && {
      eyes: hero?.querySelector<HTMLElement>(".look") ?? null,
      middle: { x: big.left - left + big.width / 2, y: big.top - top + big.height / 2 },
      radius: big.width * 0.44,
    };
  }

  #run(): void {
    if (this.#frame === undefined) {
      this.#before = performance.now();
      this.#frame = requestAnimationFrame(this.#step);
    }
  }

  readonly #step = (now: number) => {
    const seconds = Math.min(Math.max(now - this.#before, 0) / 1000, LONGEST_STEP_S);
    this.#before = now;
    for (const flyer of this.#flyers) {
      if (!this.#isHeld(flyer)) {
        this.#fly(flyer, seconds);
      }
    }
    this.#bumpEachOther();
    this.#bumpBig(now);
    for (const flyer of this.#flyers) {
      this.#draw(flyer, seconds);
    }
    this.#watch();
    const isMoving = this.#flyers.some((flyer) =>
      this.#isHeld(flyer)
        ? Math.hypot(flyer.behind.x, flyer.behind.y) > NEAR_PX
        : !this.#isHome(flyer),
    );
    if (isMoving) {
      this.#frame = requestAnimationFrame(this.#step);
    } else if (this.#press !== undefined) {
      this.#frame = undefined;
    } else {
      this.#rest();
    }
  };

  #isHeld(flyer: Flyer): boolean {
    return this.#wasDragged && this.#press?.flyer === flyer;
  }

  #isHome(flyer: Flyer): boolean {
    const { at, speed } = flyer;
    return (
      !this.#isHeld(flyer) &&
      Math.hypot(at.x, at.y) <= NEAR_PX &&
      Math.hypot(speed.x, speed.y) <= SLOW
    );
  }

  #fly({ element, home, radius, at, speed }: Flyer, seconds: number): void {
    const isLanding =
      Math.hypot(at.x, at.y) < LANDING.px && Math.hypot(speed.x, speed.y) < LANDING.speed;
    const drag = isLanding ? LANDING.drag : DRAG;
    for (const axis of ["x", "y"] as const) {
      speed[axis] += (-at[axis] * PULL - speed[axis] * drag) * seconds;
      at[axis] += speed[axis] * seconds;
      const least = radius - home[axis];
      const most = this.#size[axis] - radius - home[axis];
      const isOut = at[axis] < least ? speed[axis] < 0 : at[axis] > most && speed[axis] > 0;
      if (isOut) {
        at[axis] = at[axis] < least ? least : most;
        squash(element, axis, speed[axis]);
        speed[axis] *= -BOUNCE;
      }
    }
  }

  #bumpEachOther(): void {
    for (const [index, one] of this.#flyers.entries()) {
      for (const other of this.#flyers.slice(index + 1)) {
        const apart = {
          x: other.home.x + other.at.x - one.home.x - one.at.x,
          y: other.home.y + other.at.y - one.home.y - one.at.y,
        };
        const far = Math.hypot(apart.x, apart.y) || 1;
        const into = one.radius + other.radius - far;
        if (into <= 0) {
          continue;
        }
        const way = { x: apart.x / far, y: apart.y / far };
        const closing =
          (one.speed.x - other.speed.x) * way.x + (one.speed.y - other.speed.y) * way.y;
        for (const [flyer, side] of [
          [one, -1],
          [other, 1],
        ] as const) {
          if (!this.#isHeld(flyer)) {
            const push = Math.max(closing, 0) * BOUNCE + into * 4;
            for (const axis of ["x", "y"] as const) {
              flyer.at[axis] += (side * way[axis] * into) / 2;
              flyer.speed[axis] += side * way[axis] * push;
            }
          }
        }
      }
    }
  }

  #bumpBig(now: number): void {
    if (this.#bigAt === undefined) {
      return;
    }
    const { middle, radius } = this.#bigAt;
    for (const flyer of this.#flyers) {
      const apart = {
        x: flyer.home.x + flyer.at.x - middle.x,
        y: flyer.home.y + flyer.at.y - middle.y,
      };
      const far = Math.hypot(apart.x, apart.y) || 1;
      const way = { x: apart.x / far, y: apart.y / far };
      const closing = -(flyer.speed.x * way.x + flyer.speed.y * way.y);
      const isHeld = this.#isHeld(flyer);
      if (far > radius + flyer.radius || (!isHeld && closing <= 0)) {
        continue;
      }
      if (!isHeld) {
        flyer.speed.x += way.x * closing * (1 + BOUNCE);
        flyer.speed.y += way.y * closing * (1 + BOUNCE);
      }
      if (now - this.#bumpedAt > BIG_REST_MS) {
        this.#onBump();
      }
      this.#bumpedAt = now;
    }
  }

  #draw(flyer: Flyer, seconds: number): void {
    const { element, balls, at, behind } = flyer;
    const speed = this.#isHeld(flyer) ? this.#speedOfHand(seconds) : flyer.speed;
    const share = 1 - Math.exp(-seconds * 14);
    behind.x += (within(-speed.x * 0.03, 22) - behind.x) * share;
    behind.y += (within(-speed.y * 0.03, 22) - behind.y) * share;
    flyer.lean += (within(speed.x * 0.03, 22) - flyer.lean) * share;
    element.toggleAttribute("data-flying", !this.#isHome(flyer));
    element.style.translate = `${at.x}px ${at.y}px`;
    element.style.rotate = `${flyer.lean}deg`;
    if (balls !== null) {
      balls.style.translate = `${behind.x}px ${behind.y}px`;
    }
  }

  #speedOfHand(seconds: number): Point {
    const trail = this.#press?.trail ?? [];
    const [first, last] = [trail[0], trail.at(-1)];
    if (first === undefined || last === undefined) {
      return { x: 0, y: 0 };
    }
    const now = performance.now();
    const isStill = now - last.ms > SPEED_MS;
    const over = Math.max((last.ms - first.ms) / 1000, seconds, 0.008);
    return isStill
      ? { x: 0, y: 0 }
      : { x: (last.x - first.x) / over, y: (last.y - first.y) / over };
  }

  /** Has the big cloud look at the one that is played with. */
  #watch(): void {
    if (!this.#bigAt?.eyes || this.#thrown === undefined) {
      return;
    }
    const { middle, eyes } = this.#bigAt;
    const { home, at } = this.#thrown;
    const to = { x: home.x + at.x - middle.x, y: home.y + at.y - middle.y };
    const far = Math.max(Math.hypot(to.x, to.y), 90);
    eyes.style.setProperty("--look-x", (to.x / far).toFixed(2));
    eyes.style.setProperty("--look-y", (to.y / far).toFixed(2));
  }

  #rest(): void {
    if (this.#frame !== undefined) {
      cancelAnimationFrame(this.#frame);
      this.#frame = undefined;
    }
    for (const { element, balls } of this.#flyers) {
      delete element.dataset["flying"];
      element.style.removeProperty("translate");
      element.style.removeProperty("rotate");
      balls?.style.removeProperty("translate");
    }
    this.#flyers = [];
    this.#thrown = undefined;
    this.#bigAt?.eyes?.style.removeProperty("--look-x");
    this.#bigAt?.eyes?.style.removeProperty("--look-y");
    this.#bigAt = undefined;
  }
}

/** Flattens a cloud against what it hits, the more the faster it was. */
function squash(element: HTMLElement, axis: "x" | "y", speed: number): void {
  const flat = 1 - within(Math.abs(speed) / 2600, 0.35);
  const wide = 2 - flat;
  if (flat < 0.97) {
    element
      .querySelector(".busy")
      ?.animate(
        [
          { scale: axis === "x" ? `${flat} ${wide}` : `${wide} ${flat}` },
          { scale: axis === "x" ? "1.06 0.95" : "0.95 1.06", offset: 0.55 },
          { scale: "1 1" },
        ],
        { duration: 340, easing: "ease-out" },
      );
  }
}
