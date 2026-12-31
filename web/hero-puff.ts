import { note } from "./note.ts";
import { SLOP } from "./swipe.ts";

type Point = { x: number; y: number };
type Press = {
  pointer: number;
  start: Point;
  last: Point;
  origin: Point;
  height: number;
  downAt: number;
  moved: boolean;
  over: AbortController;
};

export type PuffPhase = "rest" | "squish" | "pop";

// agent-default (not a user rule): 2026-12-30 — how long a tap lasts before a press begins squishing, how fast charge builds, and when the cloud scrunches its eyes and shivers.
const TAP_MS = 190;
const CHARGE_PER_S = 1.25;
const SQUISH_AT = 0.18;
const TREMBLE_AT = 0.72;
const TREMBLE_RAD_PER_MS = 0.085;
const RING_AT = 0.15;

// agent-default (not a user rule): 2026-12-30 — how much the cloud flattens and widens under a full press, and how springy the pop back is.
const SQUISH_X = 0.34;
const SQUISH_Y = 0.34;
const SINK_CLEAR_PX = 16;
const SINK_CARD_PX = 36;
const ROLL_PX = 24;
const SKEW_DEG = 9;
const ROT_DEG = 8;
const POS_SPRING = { pull: 150, drag: 10.5 };
const SCALE_SPRING = { pull: 210, drag: 11.5 };
const LONGEST_STEP_S = 0.032;
const REST_ENERGY = 0.35;

const clamp = (value: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, value));

/**
 * Lets the big cloud on Focus be pressed down to squash wider and flatter, then released to pop back with a gust.
 * Moves only GPU-composited transforms on its button, and asks for frames only while pressed or springing back.
 */
export class HeroPuff {
  readonly #hero: HTMLElement;
  readonly #isBehindCard: () => boolean;
  readonly #onPhase: (phase: PuffPhase) => void;
  readonly #onPop: (origin: Point, power: number) => void;
  readonly #target: () => HTMLElement | null;
  readonly #over = new AbortController();

  #press: Press | undefined;
  #wasPuffed = false;
  #phase: PuffPhase = "rest";
  #frame: number | undefined;
  #before = 0;

  #charge = 0;
  #x = 0;
  #y = 0;
  #vx = 0;
  #vy = 0;
  #sx = 1;
  #sy = 1;
  #vsx = 0;
  #vsy = 0;
  #skew = 0;
  #rot = 0;
  #vrot = 0;
  #rings = new Set<HTMLElement>();

  constructor(
    hero: HTMLElement,
    isBehindCard: () => boolean,
    onPhase: (phase: PuffPhase) => void,
    onPop: (origin: Point, power: number) => void,
    target: () => HTMLElement | null = () => hero.querySelector<HTMLElement>("button"),
  ) {
    this.#hero = hero;
    this.#isBehindCard = isBehindCard;
    this.#onPhase = onPhase;
    this.#onPop = onPop;
    this.#target = target;
    const { signal } = this.#over;
    hero.addEventListener("pointerdown", this.#down, { signal });
    // The click after a squished press is no tap.
    hero.addEventListener("click", this.#click, { signal, capture: true });
  }

  stop(): void {
    this.#press?.over.abort();
    this.#press = undefined;
    this.#over.abort();
    for (const ring of this.#rings) {
      ring.remove();
    }
    this.#rings.clear();
    this.#rest();
  }

  /** Puts the cloud down when its screen leaves from under the finger. */
  letGo(): void {
    if (this.#press !== undefined) {
      this.#press.over.abort();
      this.#press = undefined;
      this.#rest();
    }
  }

  #button(): HTMLElement | null {
    return this.#target();
  }

  #setPhase(next: PuffPhase): void {
    if (this.#phase !== next) {
      this.#phase = next;
      this.#onPhase(next);
    }
  }

  readonly #click = (event: MouseEvent) => {
    // iOS at times clicks without saying that the finger left.
    if (this.#press !== undefined && event.detail !== 0) {
      note("lost lift", { by: "click" });
      this.#lift(this.#press, false);
    }
    if (this.#wasPuffed) {
      this.#wasPuffed = false;
      event.stopPropagation();
      event.preventDefault();
    }
  };

  readonly #down = (event: PointerEvent) => {
    if (event.button !== 0 || !event.isPrimary) {
      return;
    }
    // The first finger of a new touch says that the one before has left, though iOS may not have.
    this.#press?.over.abort();
    const { left, top, width, height } = this.#hero.getBoundingClientRect();
    const over = new AbortController();
    const { signal } = over;
    this.#wasPuffed = false;
    const press: Press = {
      pointer: event.pointerId,
      start: { x: event.clientX, y: event.clientY },
      last: { x: event.clientX, y: event.clientY },
      origin: { x: left + width / 2, y: top + height / 2 },
      height,
      downAt: performance.now(),
      moved: false,
      over,
    };
    this.#press = press;
    this.#charge = 0.04;
    this.#hero.dataset["squish"] = "";
    window.addEventListener("pointermove", this.#move, { signal, passive: true });
    window.addEventListener("pointerup", this.#up, { signal });
    window.addEventListener("pointercancel", this.#up, { signal });
    window.addEventListener("blur", () => this.#lift(press, true), { signal });
    document.addEventListener(
      "visibilitychange",
      () => {
        if (document.visibilityState === "hidden") {
          this.#lift(press, true);
        }
      },
      { signal },
    );
    this.#run();
  };

  readonly #move = (event: PointerEvent) => {
    const press = this.#press;
    if (press === undefined || event.pointerId !== press.pointer) {
      return;
    }
    press.last = { x: event.clientX, y: event.clientY };
    this.#run();
    if (
      !press.moved &&
      Math.hypot(press.last.x - press.start.x, press.last.y - press.start.y) >= SLOP
    ) {
      press.moved = true;
    }
  };

  readonly #up = (event: PointerEvent) => {
    const press = this.#press;
    if (press !== undefined && event.pointerId === press.pointer) {
      this.#lift(press, event.type === "pointercancel");
    }
  };

  #lift(press: Press, isCancelled: boolean): void {
    press.over.abort();
    this.#press = undefined;
    const elapsed = performance.now() - press.downAt;
    const isTap = !press.moved && elapsed < TAP_MS && this.#charge < SQUISH_AT;
    if (isTap) {
      this.#wasPuffed = false;
      this.#rest();
      return;
    }
    this.#wasPuffed = true;
    const power = this.#charge;
    this.#charge = 0;
    if (isCancelled) {
      this.#setPhase("rest");
      this.#run();
      return;
    }
    this.#vsx = 2.8 * power + 1.2;
    this.#vsy = 3.6 * power + 1.5;
    this.#vy = -(this.#isBehindCard() ? 500 : 310) * Math.max(power, 0.42);
    if (power >= RING_AT) {
      this.#spawnRing(power);
    }
    this.#setPhase("pop");
    this.#onPop(press.origin, power);
    this.#run();
  }

  #spawnRing(power: number): void {
    const ring = document.createElement("span");
    ring.className = "puff-ring";
    ring.ariaHidden = "true";
    this.#hero.append(ring);
    this.#rings.add(ring);
    const anim = ring.animate(
      [
        { scale: "0.72", opacity: 0.55 },
        { scale: String((1.45 + power * 0.55).toFixed(2)), opacity: 0 },
      ],
      { duration: 420, easing: "cubic-bezier(0.16, 1, 0.3, 1)" },
    );
    const done = () => {
      ring.remove();
      this.#rings.delete(ring);
    };
    anim.addEventListener("finish", done);
    anim.addEventListener("cancel", done);
  }

  #run(): void {
    if (this.#frame === undefined) {
      this.#before = performance.now();
      this.#frame = requestAnimationFrame(this.#step);
    }
  }

  readonly #step = (now: number) => {
    const dt = Math.min(Math.max(now - this.#before, 0) / 1000, LONGEST_STEP_S);
    this.#before = now;
    const press = this.#press;
    if (press !== undefined) {
      const dx = press.last.x - press.start.x;
      const dy = press.last.y - press.start.y;
      const wasFull = this.#charge === 1;
      this.#charge = Math.min(1, this.#charge + dt * CHARGE_PER_S);
      const isFull = this.#charge === 1;
      if (isFull && !wasFull) {
        const shiver = this.#button()?.animate([{ translate: "-0.5px" }, { translate: "0.5px" }], {
          duration: Math.PI / TREMBLE_RAD_PER_MS,
          direction: "alternate",
          easing: "ease-in-out",
          iterations: Infinity,
        });
        press.over.signal.addEventListener("abort", () => shiver?.cancel());
      }
      const damp = 1 - Math.exp(-dt * 18);
      let settled = isFull;
      // agent-default (not a user rule): 2026-12-30 — settle within half the last decimal place drawn for that transform.
      const follow = (value: number, target: number, precision = 0.005) => {
        const next = value + (target - value) * damp;
        if (Math.abs(target - next) < precision) {
          return target;
        }
        settled = false;
        return next;
      };
      const tremble =
        this.#charge > TREMBLE_AT && !isFull
          ? Math.sin(now * TREMBLE_RAD_PER_MS) *
            2.2 *
            ((this.#charge - TREMBLE_AT) / (1 - TREMBLE_AT))
          : 0;
      const targetX = clamp(dx * 0.22, -ROLL_PX, ROLL_PX) + tremble;
      const sink = this.#isBehindCard()
        ? SINK_CARD_PX
        : Math.min(SINK_CLEAR_PX, press.height * 0.12);
      const targetY = sink * this.#charge + clamp(dy * 0.14, -8, 14);
      this.#x = follow(this.#x, targetX);
      this.#y = follow(this.#y, targetY);
      this.#vx = 0;
      this.#vy = 0;
      this.#sx = follow(this.#sx, 1 + SQUISH_X * this.#charge, 0.0005);
      this.#sy = follow(this.#sy, 1 - SQUISH_Y * this.#charge, 0.0005);
      this.#vsx = 0;
      this.#vsy = 0;
      this.#skew = follow(this.#skew, clamp(dx * 0.08, -SKEW_DEG, SKEW_DEG));
      this.#rot = follow(this.#rot, clamp(dx * 0.06, -ROT_DEG, ROT_DEG));
      this.#vrot = 0;
      this.#hero.style.setProperty("--look-x", clamp(dx / 80, -0.8, 0.8).toFixed(2));
      this.#hero.style.setProperty("--look-y", (0.28 * this.#charge).toFixed(2));
      if (this.#charge >= SQUISH_AT) {
        this.#setPhase("squish");
      }
      this.#draw();
      this.#frame = settled ? undefined : requestAnimationFrame(this.#step);
      return;
    }

    this.#vx += (-this.#x * POS_SPRING.pull - this.#vx * POS_SPRING.drag) * dt;
    this.#vy += (-this.#y * POS_SPRING.pull - this.#vy * POS_SPRING.drag) * dt;
    this.#x += this.#vx * dt;
    this.#y += this.#vy * dt;

    this.#vsx += ((1 - this.#sx) * SCALE_SPRING.pull - this.#vsx * SCALE_SPRING.drag) * dt;
    this.#vsy += ((1 - this.#sy) * SCALE_SPRING.pull - this.#vsy * SCALE_SPRING.drag) * dt;
    this.#sx = clamp(this.#sx + this.#vsx * dt, 0.62, 1.42);
    this.#sy = clamp(this.#sy + this.#vsy * dt, 0.62, 1.42);

    this.#skew += (0 - this.#skew) * (1 - Math.exp(-dt * 14));
    this.#vrot += ((0 - this.#rot) * 140 - this.#vrot * 12) * dt;
    this.#rot += this.#vrot * dt;

    const energy =
      Math.hypot(this.#x, this.#y) +
      Math.hypot(this.#vx, this.#vy) * 0.04 +
      (Math.abs(this.#sx - 1) + Math.abs(this.#sy - 1)) * 45 +
      (Math.abs(this.#vsx) + Math.abs(this.#vsy)) * 2 +
      Math.abs(this.#skew) +
      Math.abs(this.#rot);

    if (energy > REST_ENERGY) {
      this.#draw();
      this.#frame = requestAnimationFrame(this.#step);
    } else {
      this.#rest();
    }
  };

  #draw(): void {
    const button = this.#button();
    if (button === null) {
      return;
    }
    button.style.transform =
      `translate(${this.#x.toFixed(2)}px, ${this.#y.toFixed(2)}px) ` +
      `rotate(${this.#rot.toFixed(2)}deg) ` +
      `skewX(${this.#skew.toFixed(2)}deg) ` +
      `scale(${this.#sx.toFixed(3)}, ${this.#sy.toFixed(3)})`;
  }

  #rest(): void {
    if (this.#frame !== undefined) {
      cancelAnimationFrame(this.#frame);
      this.#frame = undefined;
    }
    this.#charge = 0;
    this.#x = 0;
    this.#y = 0;
    this.#vx = 0;
    this.#vy = 0;
    this.#sx = 1;
    this.#sy = 1;
    this.#vsx = 0;
    this.#vsy = 0;
    this.#skew = 0;
    this.#rot = 0;
    this.#vrot = 0;
    delete this.#hero.dataset["squish"];
    this.#hero.style.removeProperty("--look-x");
    this.#hero.style.removeProperty("--look-y");
    this.#button()?.style.removeProperty("transform");
    this.#setPhase("rest");
  }
}
