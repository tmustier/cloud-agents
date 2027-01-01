// @vitest-environment jsdom
import { createElement } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { TuggingCloud } from "../../web/pulled-cloud.tsx";
import { heave } from "../../web/tug.ts";

type Move = { readonly part: Element; readonly frames: Array<Keyframe>; readonly isRound: boolean };

const animate = Object.getOwnPropertyDescriptor(Element.prototype, "animate");
let moves: Array<Move> = [];
let unmount = () => {};

const numbersIn = (frame: Keyframe | undefined) =>
  [...String(frame?.["transform"]).matchAll(/-?[\d.]+/g)].map(([one]) => Number(one) + 0);

const framesOf = (selector: string, isRound: boolean): Array<Keyframe> =>
  moves.find((move) => move.part.matches(selector) && move.isRound === isRound)?.frames ?? [];
const startOf = (selector: string) => framesOf(selector, false);
const roundOf = (selector: string) => framesOf(selector, true);

const leanIn = (frame: Keyframe) => numbersIn(frame)[0] ?? 0;
const opacitiesOf = (selector: string) =>
  startOf(selector).map(({ opacity, offset }) => ({ opacity: Number(opacity), offset }));

const shownAt = (selector: string, at: number) =>
  opacitiesOf(selector).findLast(({ offset }) => Number(offset) <= at)?.opacity ?? 0;

beforeEach(() => {
  moves = [];
  Object.defineProperty(Element.prototype, "animate", {
    configurable: true,
    value(this: Element, frames: Array<Keyframe>, { iterations }: KeyframeAnimationOptions) {
      moves.push({ part: this, frames, isRound: iterations === Infinity });
      return { cancel: vi.fn() };
    },
  });
  const heading = document.createElement("button");
  const place = document.createElement("div");
  document.body.append(heading, place);
  const root = createRoot(place);
  flushSync(() => root.render(createElement(TuggingCloud)));
  unmount = () => {
    flushSync(() => root.unmount());
    document.body.replaceChildren();
  };
  const cloud = place.querySelector<HTMLElement>(".tugging");
  if (cloud === null) {
    throw new Error("No cloud was drawn.");
  }
  heave(cloud, heading);
});

afterEach(() => {
  unmount();
  if (animate === undefined) {
    Reflect.deleteProperty(Element.prototype, "animate");
  } else {
    Object.defineProperty(Element.prototype, "animate", animate);
  }
});

describe("the pull of the cloud that holds a heading", () => {
  it("goes from digging in straight into a round, and from each round into the next", () => {
    for (const part of [".heaves", ".hauls", "button"]) {
      const round = roundOf(part);
      expect(round, part).not.toHaveLength(0);
      expect(numbersIn(round.at(0)), part).toEqual(numbersIn(startOf(part).at(-1)));
      expect(numbersIn(round.at(-1)), part).toEqual(numbersIn(round.at(0)));
    }
    expect(moves.filter(({ part }) => part.matches(".sweat > i"))).toHaveLength(4);
  });

  // Thomas, 30 December 2026: "should be tugging constantly"; 1 January 2027: "it should be consrantly pulling, here you have it pulling then pausing".
  it("never lets up once it has dug in", () => {
    const leans = roundOf(".heaves").map(leanIn);
    expect(Math.min(...leans)).toBeGreaterThan(0.6 * Math.max(...leans));
    const lifts = roundOf("button").map((frame) => -(numbersIn(frame)[0] ?? 0));
    expect(Math.min(...lifts)).toBeGreaterThan(0.6 * Math.max(...lifts));
    for (const eyes of [".open-eyes", ".shut-eyes"]) {
      expect(roundOf(eyes), eyes).toHaveLength(0);
    }
    expect(opacitiesOf(".shut-eyes").at(-1)?.opacity).toBe(1);
  });

  // Thomas, 1 January 2027: "the cloud isn’t really recognisable when distorted / feels like a separate character".
  it("leaves the cloud within a tenth of its own shape", () => {
    for (const frame of [...startOf(".heaves"), ...roundOf(".heaves")]) {
      const [, wide = 0, tall = 0] = numbersIn(frame);
      expect(Math.abs(wide - 1)).toBeLessThan(0.1);
      expect(Math.abs(tall - 1)).toBeLessThan(0.1);
    }
  });

  // A recording from his iPhone, 2 January 2027: with 1,100 keyframes it drew nothing for 300 to 500 ms at a time.
  it("leaves an iPhone few keyframes to work out", () => {
    // agent-default (not a user rule): 2027-01-02 — about twice what the pull has.
    expect(moves.flatMap(({ frames }) => frames).length).toBeLessThan(200);
  });

  it("has each drop fly off without turning over, and begin anew unseen", () => {
    for (const { frames } of moves.filter(({ part }) => part.matches(".sweat > i"))) {
      const turns = frames.map((frame) => numbersIn(frame)[2] ?? 0);
      for (const [which, turned] of turns.slice(1).entries()) {
        expect(Math.abs(turned - (turns[which] ?? 0))).toBeLessThan(90);
      }
      expect(numbersIn(frames.at(0))[3]).toBe(0);
      expect(frames.at(-1)?.opacity).toBe(0);
      const offsets = frames.map(({ offset }) => Number(offset));
      expect(offsets).toEqual(offsets.toSorted((one, other) => one - other));
    }
  });

  it("shows one pair of eyes at a time", () => {
    for (const at of [0, 0.2, 0.3, 0.4, 0.7, 1]) {
      expect(shownAt(".open-eyes", at) + shownAt(".shut-eyes", at)).toBe(1);
    }
  });

  it("moves the heading as the paws that hold it", () => {
    expect(startOf("button")).toEqual(startOf(".hauls"));
    expect(roundOf("button")).toEqual(roundOf(".hauls"));
  });
});
