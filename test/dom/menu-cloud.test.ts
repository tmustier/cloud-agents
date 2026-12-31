// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vite-plus/test";
import { lookAt, puffUp } from "../../web/menu-cloud.ts";

const motion = vi.hoisted(() => {
  const wanted = { matches: false, addEventListener: () => undefined };
  vi.stubGlobal("matchMedia", () => wanted);
  return wanted;
});

afterEach(() => {
  motion.matches = false;
  document.body.replaceChildren();
});

function menuWith(entryAt: DOMRect) {
  const main = document.createElement("main");
  main.innerHTML = `<span class="menu-cloud"><svg><g class="look"><g class="blink"></g></g></svg></span><a class="place-link"></a>`;
  document.body.append(main);
  const cloud = main.querySelector<HTMLElement>(".menu-cloud");
  const entry = main.querySelector<HTMLElement>(".place-link");
  if (cloud === null || entry === null) {
    throw new Error("No menu");
  }
  cloud.getBoundingClientRect = () => new DOMRect(22, 20, 66, 56);
  entry.getBoundingClientRect = () => entryAt;
  return { main, cloud, entry };
}

it("turns the eyes of the menu's cloud to the entry a finger is on, and back", () => {
  const { main, cloud, entry } = menuWith(new DOMRect(12, 200, 290, 48));
  lookAt(main, entry);
  const [x, y] = ["--look-x", "--look-y"].map((name) => Number(cloud.style.getPropertyValue(name)));
  expect(x).toBeGreaterThan(0);
  expect(y).toBeGreaterThan(0.8);
  expect(Math.hypot(x ?? 0, y ?? 0)).toBeLessThanOrEqual(1.01);

  lookAt(main, undefined);
  expect(cloud.style.getPropertyValue("--look-x")).toBe("");
  expect(cloud.style.getPropertyValue("--look-y")).toBe("");
});

it("turns its eyes less far to an entry right under it", () => {
  const { main, cloud, entry } = menuWith(new DOMRect(12, 60, 290, 48));
  lookAt(main, entry);
  expect(Number(cloud.style.getPropertyValue("--look-y"))).toBeLessThan(0.6);
});

it("puffs the cloud up as its way to the menu ends, and not for somebody who wants less motion", () => {
  const moves: Array<{ of: string; options: KeyframeAnimationOptions }> = [];
  Object.defineProperty(Element.prototype, "animate", {
    configurable: true,
    value(this: Element, _: unknown, options: KeyframeAnimationOptions) {
      moves.push({ of: this.getAttribute("class") ?? this.tagName, options });
      return {};
    },
  });
  Object.defineProperty(Element.prototype, "getAnimations", {
    configurable: true,
    value: () => [{ currentTime: 40, effect: { getComputedTiming: () => ({ endTime: 240 }) } }],
  });

  motion.matches = true;
  const calm = menuWith(new DOMRect());
  puffUp(calm.main);
  expect(moves).toEqual([]);
  expect(calm.cloud.dataset["puffed"]).toBeUndefined();

  motion.matches = false;
  const { main, cloud } = menuWith(new DOMRect());
  puffUp(main);
  expect(cloud.dataset["puffed"]).toBe("");
  expect(moves.map(({ of }) => of)).toEqual(["svg", "look", "blink"]);
  expect(moves[0]?.options).toMatchObject({ duration: 460, delay: 140 });
  expect(moves[1]?.options).toMatchObject({ duration: 200 });
  expect(moves[2]?.options).toMatchObject({ delay: 360 });
});
