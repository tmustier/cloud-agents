import { EDGE, PUFFS_OF_CLOUD, fluffOf } from "../src/cloud-shape.ts";

/** What the page shows of a pull of the +: how far along it is, and what the cloud does. */
export type PullPhase = "pulled" | "arming" | "listening" | "back" | "off";

/** Explicit animation lifecycle of `PullMotion`. */
export type PullMotionPhase = "idle" | "pulling" | "springing" | "flying";

/** The size of the + and its distance from the edges, as in page.css. */
const PLUS_PX = 56;
const EDGE_PX = 16;
/** The size of the cloud, as in page.css. */
const CLOUD = { width: 116, height: 98 };
/** The width of the cloud in a row. */
const MARK_PX = 18;
const FLIGHT_MS = 760;
/** How often a bar is added to the wave. */
const BEAT_S = 0.045;

class Spring {
  at = 0;
  to = 0;
  #speed = 0;
  readonly #stiffness: number;
  readonly #damping: number;

  constructor(stiffness: number, damping: number) {
    this.#stiffness = stiffness;
    this.#damping = damping;
  }

  step(seconds: number): void {
    this.#speed += ((this.to - this.at) * this.#stiffness - this.#speed * this.#damping) * seconds;
    this.at += this.#speed * seconds;
  }

  settle(): void {
    this.at = this.to;
    this.#speed = 0;
  }

  kick(speed: number): void {
    this.#speed += speed;
  }

  isAtRest(near: number): boolean {
    return Math.abs(this.to - this.at) < near && Math.abs(this.#speed) < near * 20;
  }
}

const within = (value: number, least: number, most: number) =>
  Math.min(most, Math.max(least, value));

function part<T extends HTMLElement | SVGElement = HTMLElement>(
  stage: HTMLElement,
  selector: string,
): T {
  const found = stage.querySelector<T>(selector);
  if (found === null) {
    throw new Error(`The pull has no ${selector}.`);
  }
  return found;
}

/** Moves the bar that the + stretches into, the cloud behind it and the words over it, until `stop`. */
export class PullMotion {
  readonly #stage: HTMLElement;
  readonly #isStill: boolean;
  readonly #onRest: () => void;
  readonly #parts;
  readonly #waves: Array<number>;
  readonly #pull = new Spring(900, 46);
  readonly #drift = new Spring(260, 20);
  readonly #rise = new Spring(330, 20);
  readonly #dim = new Spring(260, 32);
  #phase: PullPhase = "pulled";
  #motionPhase: PullMotionPhase = "pulling";
  #frame = 0;
  #flightFrame = 0;
  #flightMark: HTMLElement | undefined;
  #flightResolve: (() => void) | undefined;
  #flightAnimations: Array<Animation> = [];
  #last = performance.now();
  #beat = 0;
  #level = 0;
  #loudness: () => number = () => 0;

  constructor(stage: HTMLElement, isStill: boolean, onRest: () => void) {
    this.#stage = stage;
    this.#isStill = isStill;
    this.#onRest = onRest;
    this.#parts = {
      dim: part(stage, ".pull-dim"),
      words: part(stage, ".pull-words"),
      sky: part(stage, ".pull-sky"),
      cloud: part(stage, ".pull-cloud"),
      fluff: part<SVGElement>(stage, ".pull-cloud .fluff"),
      bar: part(stage, ".pull-bar"),
      icon: part<SVGElement>(stage, ".pull-bar > svg"),
      wave: part(stage, ".pull-wave"),
    };
    this.#waves = [...this.#parts.wave.children].map(() => 0);
    this.#drift.at = this.#drift.to = this.#width - EDGE_PX - PLUS_PX;
    this.#frame = requestAnimationFrame(this.#step);
  }

  get motionPhase(): PullMotionPhase {
    return this.#motionPhase;
  }

  /** How far the + can be pulled. */
  get most(): number {
    return this.#width - 2 * EDGE_PX - PLUS_PX;
  }

  get #width(): number {
    return this.#stage.clientWidth;
  }

  pull(px: number): void {
    // Past the edge it follows less and less, as a list does.
    this.#pull.to = px > this.most ? this.most + (px - this.most) * 0.2 : Math.max(0, px);
  }

  enter(phase: PullPhase): void {
    if (phase === "listening" && this.#phase === "arming") {
      this.#rise.kick(4);
    }
    this.#phase = phase;
  }

  hears(loudness: () => number): void {
    this.#loudness = loudness;
  }

  letGo(): void {
    this.#loudness = () => 0;
    this.pull(0);
    if (this.#motionPhase === "pulling") {
      this.#motionPhase = "springing";
    }
  }

  stop(): void {
    this.#motionPhase = "idle";
    cancelAnimationFrame(this.#frame);
    this.#frame = 0;
    cancelAnimationFrame(this.#flightFrame);
    this.#flightFrame = 0;
    for (const animation of this.#flightAnimations) {
      animation.cancel();
    }
    this.#flightAnimations = [];
    if (this.#flightMark !== undefined) {
      this.#flightMark.style.visibility = "";
      this.#flightMark = undefined;
    }
    const resolve = this.#flightResolve;
    this.#flightResolve = undefined;
    resolve?.();
  }

  /** Takes the cloud to the mark that `find` gives once the list has it, and becomes it. */
  async fly(find: () => HTMLElement | undefined): Promise<void> {
    if (this.#motionPhase === "idle") {
      return;
    }
    this.#motionPhase = "flying";
    const { cloud, sky, words } = this.#parts;
    sky.dataset["free"] = "";
    const wordsLeave = { opacity: 0, transform: "translateY(-60px) scale(0.7)" };
    this.#flightAnimations.push(
      words.animate([this.#isStill ? { opacity: 0 } : wordsLeave], {
        duration: 190,
        easing: "ease-in",
        fill: "forwards",
      }),
    );
    if (this.#isStill) {
      const fade = cloud.animate([{ opacity: 0 }], { duration: 190, fill: "forwards" });
      this.#flightAnimations.push(fade);
      await fade.finished.catch(() => {});
      if (this.#motionPhase !== "flying") {
        return;
      }
      this.#land(undefined);
      return;
    }
    const from = new DOMMatrix(getComputedStyle(cloud).transform);
    const began = performance.now();
    let mark: HTMLElement | undefined;
    let end = { x: from.e, y: from.f - 160 };
    const home = () => {
      const { left, top } = this.#stage.getBoundingClientRect();
      return { x: left + cloud.offsetLeft, y: top + sky.offsetTop + cloud.offsetTop };
    };
    await new Promise<void>((resolve) => {
      this.#flightResolve = resolve;
      const step = (now: number) => {
        if (this.#motionPhase !== "flying") {
          return;
        }
        const t = Math.min(1, (now - began) / FLIGHT_MS);
        mark ??= find();
        if (mark?.isConnected) {
          this.#flightMark = mark;
          mark.style.visibility = "hidden";
          const box = mark.getBoundingClientRect();
          const { x, y } = home();
          end = {
            x: box.left + box.width / 2 - x - CLOUD.width / 2,
            y: box.top + box.height / 2 - y - CLOUD.height / 2,
          };
        }
        // It crouches, then leaps.
        const crouch = t < 0.16 ? Math.sin((t / 0.16) * Math.PI) : 0;
        const u = Math.max(0, (t - 0.16) / 0.84);
        const climbed = u < 0.5 ? 2 * u * u : 1 - (2 - 2 * u) ** 2 / 2;
        const arc = Math.sin(u * Math.PI);
        const x = from.e + (end.x - from.e) * (1 - (1 - u) ** 2);
        const y = from.f + crouch * 14 + (end.y - from.f) * climbed - arc * 26;
        const size = 1 + (MARK_PX / CLOUD.width - 1) * climbed;
        cloud.style.transform = `translate(${x}px, ${y}px) rotate(${arc * 14}deg) scale(${size * (1 + crouch * 0.08)}, ${size * (1 - crouch * 0.16)})`;
        if (mark === undefined) {
          cloud.style.opacity = String(1 - climbed);
        }
        if (t < 1) {
          this.#flightFrame = requestAnimationFrame(step);
        } else {
          this.#flightFrame = 0;
          this.#flightResolve = undefined;
          resolve();
        }
      };
      this.#flightFrame = requestAnimationFrame(step);
    });
    if (this.#motionPhase !== "flying") {
      return;
    }
    this.#land(mark);
  }

  #land(mark: HTMLElement | undefined): void {
    this.#flightMark = undefined;
    this.#flightAnimations = [];
    this.#parts.cloud.style.visibility = "hidden";
    if (mark !== undefined) {
      mark.style.visibility = "";
      mark.animate([{ scale: 1.5 }, { scale: 0.85 }, { scale: 1 }], {
        duration: 320,
        easing: "ease-out",
      });
    }
    this.#rise.to = 0;
    this.#rise.settle();
    this.#motionPhase = "springing";
  }

  readonly #step = (now: number): void => {
    if (this.#motionPhase === "idle") {
      return;
    }
    const seconds = Math.min(0.032, Math.max(0, (now - this.#last) / 1000));
    this.#last = now;
    const springs = [this.#pull, this.#drift, this.#rise, this.#dim];
    for (const spring of springs) {
      if (this.#isStill) {
        spring.settle();
      } else {
        spring.step(seconds / 2);
        spring.step(seconds / 2);
      }
    }
    const isHeld = this.#motionPhase === "pulling";
    const isFlying = this.#motionPhase === "flying";
    const isAwake = this.#phase === "listening" || this.#phase === "back";
    const pulled = Math.max(-10, this.#pull.at);
    const open = within(pulled / 70, 0, 1);
    const { bar, icon, dim, words } = this.#parts;
    bar.style.inlineSize = `${PLUS_PX + pulled}px`;
    icon.style.opacity = String(1 - open);
    icon.style.rotate = `${-90 * open}deg`;
    this.#dim.to = !isHeld ? 0 : isAwake ? 1 : open * 0.35;
    dim.style.opacity = String(within(this.#dim.at, 0, 1));
    if (!isFlying) {
      words.style.opacity = String(within((this.#dim.at - 0.35) / 0.5, 0, 1));
      this.#moveCloud(pulled, open);
    }
    this.#sound(now, seconds, isAwake);
    const isDone =
      this.#motionPhase === "springing" &&
      this.#pull.isAtRest(0.4) &&
      this.#rise.isAtRest(0.01) &&
      this.#dim.isAtRest(0.01);
    if (isDone) {
      this.#frame = 0;
      this.#motionPhase = "idle";
      this.#onRest();
    } else {
      this.#frame = requestAnimationFrame(this.#step);
    }
  };

  #moveCloud(pulled: number, open: number): void {
    const { cloud } = this.#parts;
    const grown = Math.min(1, (PLUS_PX + pulled) / 136);
    const heights = { pulled: open * 0.5, arming: 0.62, listening: 1, back: 0.32, off: 0 };
    this.#rise.to = this.#motionPhase === "pulling" ? heights[this.#phase] : 0;
    // It stands over the end that the thumb holds, and within the bar while that is short.
    this.#drift.to =
      this.#width - EDGE_PX - PLUS_PX - pulled + Math.min(0, (PLUS_PX + pulled - CLOUD.width) / 2);
    const leans = within((this.#drift.to - this.#drift.at) * 0.35, -16, 16);
    const up = this.#rise.at * 70 * (0.55 + 0.45 * grown) - 30;
    cloud.style.visibility = this.#rise.at > 0.015 ? "visible" : "hidden";
    cloud.style.transform = `translate(${this.#drift.at}px, ${-up}px) rotate(${leans}deg) scale(${grown * (1 + this.#level * 0.1)}, ${grown * (1 + this.#level * 0.16)})`;
  }

  #sound(now: number, seconds: number, isAwake: boolean): void {
    const loud = this.#loudness();
    this.#level += (loud - this.#level) * 0.3;
    const { fluff, wave } = this.#parts;
    const radii = PUFFS_OF_CLOUD.map(({ r }, index) => {
      const own = index === 0 || this.#isStill ? 0 : 0.5 + 0.5 * Math.sin(now / 90 + index * 2.1);
      return r * (1 + this.#level * own * 0.3);
    });
    fluff.setAttribute("d", fluffOf(EDGE, radii));
    wave.style.opacity = isAwake ? "1" : "0";
    this.#beat += seconds;
    if (!isAwake || this.#beat < BEAT_S) {
      return;
    }
    this.#beat = 0;
    this.#waves.push(loud);
    this.#waves.shift();
    wave.querySelectorAll<HTMLElement>("i").forEach((one, index) => {
      one.style.scale = `1 ${within(this.#waves[index] ?? 0, 0.12, 1)}`;
    });
  }
}
