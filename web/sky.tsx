import { useEffect, useRef, useState } from "react";
import type { RefObject } from "react";
import { BusyCloud } from "./cloud.tsx";
import type { BusyFace } from "./cloud.tsx";
import { ticks } from "./haptics.ts";
import { useReducedMotion } from "./hooks.ts";
import { SkyMotion } from "./sky-motion.ts";

// agent-default (not a user rule): 2026-12-30 — how soon one tap has to follow another to have a cloud juggle faster still, and at which one it drops its balls.
const IN_A_ROW_MS = 1000;
const DROPS_AT = 5;
const FASTER = 0.55;
const DROPPED_MS = 1900;

export type SkyHandle = {
  gust: (origin: { x: number; y: number }, power: number) => void;
};

/** The agents at work drift by, juggling, and can be played with: tapped, picked up and thrown. */
export function Sky({
  names,
  hero,
  skyRef,
  onBump,
}: {
  names: ReadonlyArray<string>;
  /** The big cloud, which watches and which a thrown one bounces off. */
  hero: RefObject<HTMLElement | null>;
  skyRef?: RefObject<SkyHandle | null>;
  onBump: () => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const isStill = useReducedMotion();
  const bump = useRef(onBump);
  useEffect(() => {
    bump.current = onBump;
  }, [onBump]);
  useEffect(() => {
    if (ref.current === null || isStill) {
      return undefined;
    }
    const motion = new SkyMotion(
      ref.current,
      () => hero.current,
      () => bump.current(),
    );
    if (skyRef !== undefined) {
      skyRef.current = motion;
    }
    return () => {
      if (skyRef !== undefined && skyRef.current === motion) {
        skyRef.current = null;
      }
      motion.stop();
    };
  }, [hero, isStill, skyRef]);
  return (
    <div ref={ref} className="sky" aria-hidden="true">
      {names.map((name) => (
        <Flyer key={name} name={name} isStill={isStill} />
      ))}
    </div>
  );
}

function Flyer({ name, isStill }: { name: string; isStill: boolean }) {
  const ref = useRef<HTMLButtonElement>(null);
  const [face, setFace] = useState<BusyFace>("busy");
  const taps = useRef({ count: 0, at: 0 });
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => ticks(ref.current?.querySelector<HTMLElement>(".busy") ?? null), []);
  useEffect(() => () => clearTimeout(timer.current), []);
  const tap = () => {
    const cloud = ref.current?.querySelector<HTMLElement>(".busy");
    if (!cloud || isStill || face === "startled") {
      return;
    }
    const now = performance.now();
    const count = now - taps.current.at < IN_A_ROW_MS ? taps.current.count + 1 : 1;
    const drops = count === DROPS_AT;
    taps.current = { count: drops ? 0 : count, at: now };
    setFace(drops ? "startled" : "glad");
    hop(cloud);
    if (drops) {
      dropBalls(cloud);
    } else {
      throwHigh(cloud, count);
    }
    juggleAt(cloud, drops ? 1 : 1 + count * FASTER);
    clearTimeout(timer.current);
    timer.current = setTimeout(
      () => {
        setFace("busy");
        juggleAt(cloud, 1);
      },
      drops ? DROPPED_MS : IN_A_ROW_MS,
    );
  };
  return (
    <button ref={ref} type="button" className="flyer" tabIndex={-1} onClick={tap}>
      <BusyCloud face={face} />
      <span className="flyer-name" ref={ticks}>
        {name}
      </span>
    </button>
  );
}

function hop(cloud: HTMLElement): void {
  cloud.animate(
    [
      { translate: "0 0", scale: "1.12 0.84", easing: "ease-out" },
      { translate: "0 -26%", scale: "0.94 1.08", offset: 0.4, easing: "ease-in" },
      { translate: "0 0", scale: "1.08 0.92", offset: 0.75 },
      { translate: "0 0", scale: "1 1" },
    ],
    420,
  );
}

function throwHigh(cloud: HTMLElement, count: number): void {
  cloud.querySelector(".balls")?.animate(
    [
      { transform: "none", easing: "cubic-bezier(0.2, 0.7, 0.4, 1)" },
      {
        transform: `translateY(${-40 - count * 20}%) scale(${1 + count * 0.12}, 1.5)`,
        easing: "cubic-bezier(0.6, 0, 0.8, 0.4)",
      },
      { transform: "none" },
    ],
    680,
  );
}

/** Lets the balls fall out of the sky, and new ones come once they are gone. */
function dropBalls(cloud: HTMLElement): void {
  const balls = cloud.querySelector<HTMLElement>(".balls");
  for (const [index, ball] of [...(balls?.children ?? [])].entries()) {
    const { translate } = getComputedStyle(ball);
    ball.animate(
      [
        { translate, easing: "cubic-bezier(0.5, 0, 0.9, 0.6)" },
        { translate: `${(index - 1) * 420}% 1500%`, opacity: 1, offset: 0.45 },
        { translate: `${(index - 1) * 420}% 1500%`, opacity: 0, offset: 0.46 },
        { translate: `${(index - 1) * 420}% 1500%`, opacity: 0 },
      ],
      DROPPED_MS,
    );
  }
  balls?.animate([{ scale: 0 }, { scale: 1.2, offset: 0.7 }, { scale: 1 }], {
    delay: DROPPED_MS,
    duration: 260,
  });
}

function juggleAt(cloud: HTMLElement, rate: number): void {
  for (const animation of cloud.getAnimations({ subtree: true })) {
    if (animation.effect?.getComputedTiming().iterations === Infinity) {
      animation.updatePlaybackRate(rate);
    }
  }
}

// agent-default (not a user rule): 2026-12-30 — how long the big cloud hides behind the card when it is poked.
const HIDDEN_MS = 900;

/** Has the big cloud hop where it is alone, and duck behind the card it looks over, to peek out again. */
export function poke(hero: HTMLElement | null, isBehindCard: boolean): void {
  hero?.firstElementChild?.animate(
    isBehindCard
      ? [
          { translate: "0 0", easing: "ease-in" },
          { translate: "0 75%", offset: 0.16 },
          { translate: "0 75%", offset: 0.5, easing: "ease-out" },
          { translate: "0 48%", offset: 0.6 },
          { translate: "0 48%", offset: 0.74, easing: "cubic-bezier(0.34, 1.56, 0.64, 1)" },
          { translate: "0 0" },
        ]
      : [
          { translate: "0 0", scale: "1.08 0.9", easing: "ease-out" },
          { translate: "0 -16%", scale: "0.97 1.05", offset: 0.4, easing: "ease-in" },
          { translate: "0 0", scale: "1.05 0.94", offset: 0.75 },
          { translate: "0 0", scale: "1 1" },
        ],
    isBehindCard ? HIDDEN_MS * 1.6 : 520,
  );
}
