import { expect, it } from "vite-plus/test";
import { drag } from "../scripts/phone.ts";

it("moves a finger over the screen a frame at a time, holds it and lets go where it stopped", () => {
  const actions = drag([200, 440, 200, 720], 320, 500);
  const moves = actions.filter(({ type }) => type === "touchMove");
  expect(actions[0]).toEqual({ type: "touchDown", x: 200, y: 440 });
  expect(moves).toHaveLength(20);
  expect(moves[9]).toEqual({ type: "touchMove", x: 200, y: 580 });
  expect(actions.slice(-2)).toEqual([
    { type: "wait", durationMs: 500 },
    { type: "touchUp", x: 200, y: 720 },
  ]);
  expect(drag([0, 0, 9, 0], 0, 0).at(-1)).toEqual({ type: "touchUp", x: 9, y: 0 });
});
