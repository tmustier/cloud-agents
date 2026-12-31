// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import { SkyMotion } from "../../web/sky-motion.ts";

const FRAME_MS = 16;
let frames: Array<FrameRequestCallback> = [];
let now = 0;

beforeEach(() => {
  frames = [];
  now = 1000;
  vi.spyOn(performance, "now").mockImplementation(() => now);
  vi.stubGlobal("requestAnimationFrame", (frame: FrameRequestCallback) => frames.push(frame));
  vi.stubGlobal("cancelAnimationFrame", () => {
    frames = [];
  });
  Object.defineProperty(Element.prototype, "animate", { configurable: true, value: () => ({}) });
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  document.body.replaceChildren();
});

function place(element: HTMLElement, box: Record<string, number>): void {
  for (const [name, value] of Object.entries(box)) {
    Object.defineProperty(element, name, { value });
  }
}

function skyWith(homes: ReadonlyArray<{ x: number; y: number }>) {
  const sky = document.createElement("div");
  sky.getBoundingClientRect = () => new DOMRect(0, 0, 400, 800);
  const flyers = homes.map(({ x, y }) => {
    const flyer = document.createElement("button");
    flyer.className = "flyer";
    const cloud = document.createElement("span");
    cloud.className = "busy";
    flyer.append(cloud);
    place(flyer, { offsetLeft: x - 64, offsetTop: y - 20, offsetWidth: 128 });
    place(cloud, { offsetTop: 0, offsetWidth: 40, offsetHeight: 40 });
    sky.append(flyer);
    return flyer;
  });
  document.body.append(sky);
  return { sky, flyers };
}

function step(): boolean {
  const due = frames;
  frames = [];
  now += FRAME_MS;
  for (const frame of due) {
    frame(now);
  }
  return due.length > 0;
}

it("has each cloud that a gust scattered in front only until it is home itself, and rests once all are", () => {
  const { sky, flyers } = skyWith([
    { x: 80, y: 90 },
    { x: 300, y: 600 },
  ]);
  const motion = new SkyMotion(
    sky,
    () => null,
    () => {},
  );
  motion.gust({ x: 60, y: 90 }, 1);
  const seen = new Set<string>();
  for (let at = 0; at < 2000 && step(); at++) {
    seen.add(flyers.map((one) => (one.hasAttribute("data-flying") ? "air" : "home")).join());
  }
  expect([...seen].sort()).toEqual(expect.arrayContaining(["air,air", "home,home"]));
  expect(seen.has("home,air") || seen.has("air,home")).toBe(true);
  expect(frames).toEqual([]);
  expect(flyers.map((one) => one.style.translate)).toEqual(["", ""]);
  motion.stop();
});
