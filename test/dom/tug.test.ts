// @vitest-environment jsdom
import { createElement } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { TuggingCloud } from "../../web/pulled-cloud.tsx";
import { heave } from "../../web/tug.ts";

type Move = { readonly part: Element; readonly frames: Array<Keyframe> };

const animate = Object.getOwnPropertyDescriptor(Element.prototype, "animate");
let moves: Array<Move> = [];
let unmount = () => {};

const numbersIn = (frame: Keyframe | undefined) =>
  [...String(frame?.["transform"]).matchAll(/-?[\d.]+/g)].map(([one]) => Number(one) + 0);

const framesOf = (selector: string): Array<Array<Keyframe>> =>
  moves.filter(({ part }) => part.matches(selector)).map(({ frames }) => frames);

const shownIn = (selector: string) =>
  framesOf(selector)
    .flat()
    .flatMap(({ opacity, offset }) =>
      opacity === undefined ? [] : [{ opacity: Number(opacity), offset }],
    );

beforeEach(() => {
  moves = [];
  Object.defineProperty(Element.prototype, "animate", {
    configurable: true,
    value(this: Element, frames: Array<Keyframe>) {
      moves.push({ part: this, frames });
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

describe("the heave of the cloud that holds a heading", () => {
  it("moves every part, and ends as it begins, so that one goes on into the next", () => {
    expect(framesOf(".sweat > i")).toHaveLength(4);
    for (const part of [".heaves", ".hauls", "button", ".open-eyes", ".shut-eyes"]) {
      expect(framesOf(part), part).not.toHaveLength(0);
      for (const frames of framesOf(part)) {
        expect(numbersIn(frames.at(-1)), part).toEqual(numbersIn(frames.at(0)));
        expect(frames.at(-1)?.["opacity"], part).toBe(frames.at(0)?.["opacity"]);
      }
    }
  });

  // Thomas, 1 January 2027: "the cloud isn’t really recognisable when distorted / feels like a separate character".
  it("leaves the cloud within a tenth of its own shape", () => {
    const body = framesOf(".heaves").flat();
    expect(body).not.toHaveLength(0);
    for (const frame of body) {
      const [, , wide = 0, tall = 0] = numbersIn(frame);
      expect(Math.abs(wide - 1)).toBeLessThan(0.1);
      expect(Math.abs(tall - 1)).toBeLessThan(0.1);
    }
  });

  it("shows one pair of eyes at a time", () => {
    const shut = shownIn(".shut-eyes");
    expect(shut).not.toHaveLength(0);
    expect(shownIn(".open-eyes")).toEqual(
      shut.map(({ opacity, offset }) => ({ opacity: 1 - opacity, offset })),
    );
  });

  it("moves the heading as the paws that hold it", () => {
    expect(framesOf("button")).toEqual(framesOf(".hauls"));
  });
});
