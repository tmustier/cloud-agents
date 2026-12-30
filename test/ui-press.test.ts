import { expect, it } from "vite-plus/test";
import { resultOf } from "./ui/press.ts";

const finger = { Custom: { name: "FingerPress", args: ["Back", 0, 0.5, 0.5, 0, 0] } };
const here = new URL("https://example.org/new?project=p-app");
const back = {
  label: "Back",
  where: "/new at 34, 30",
  address: here.href,
  observed: false,
  isMoot: false,
  pushes: 0,
};

it("counts a Back that takes effect between the press check and the snapshot", () => {
  expect(resultOf(finger, back, new URL("/", here))?.isHeard).toBe(true);
  expect(resultOf(finger, back, here)?.isHeard).toBe(false);
  expect(resultOf(finger, { ...back, observed: true }, here)?.isHeard).toBe(true);
});

it("does not attribute the next action's navigation to the previous press", () => {
  expect(resultOf("Back", back, new URL("/", here))).toBeNull();
  expect(resultOf(finger, undefined, here)).toBeNull();
});

it("checks that tapping a menu button actually toggled the menu", () => {
  const menuPress = { ...back, label: "Menu", menu: { wasOpen: false } };
  expect(resultOf(finger, menuPress, here, true)?.menuToggled).toBe(true);
  expect(resultOf(finger, menuPress, here, false)?.menuToggled).toBe(false);
});
