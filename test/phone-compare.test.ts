import { expect, it } from "vite-plus/test";
import { stepsIn } from "../scripts/phone-compare.ts";

it("reads the steps to take on both iPhones", () => {
  const text = `
    # the list
    shot list
    drag 200 440 200 720 --rest 700 --hold 300
    hold 200 192
    type 180 443 hello there --now
    wait 1500
    reopen
  `;
  expect(stepsIn(text)).toEqual([
    { kind: "shot", text: "list" },
    { kind: "drag", x: 200, y: 440, toX: 200, toY: 720, ms: 400, rest: 700, hold: 300 },
    { kind: "hold", x: 200, y: 192, ms: 800 },
    { kind: "type", x: 180, y: 443, text: "hello there --now" },
    { kind: "wait", ms: 1500 },
    { kind: "reopen" },
  ]);
  expect(stepsIn("tap 1 2").at(-1)).toEqual({ kind: "shot", text: "end" });
});

it.each([
  "press 1 2",
  "tap 1",
  "shot ../x",
  "shot a b",
  "drag 1 2 3 4 --ms soon",
  "tap 1 2 --ms 5",
])("refuses what no iPhone could do before a Mac starts for it: %s", (line) =>
  expect(() => stepsIn(line)).toThrow(),
);
