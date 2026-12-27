import { expect, it } from "vite-plus/test";
import { dueWords, fieldTime, untilChoices } from "../web/later.ts";

const at = (day: number, hour: number, minute = 0) =>
  new Date(2026, 11, day, hour, minute).getTime();
const offered = (now: number) =>
  untilChoices(now).map((choice) => `${choice.label} ${dueWords(choice.at, now)}`);

it("offers the next evening and mornings, and none twice or about to come", () => {
  expect(offered(at(28, 9))).toEqual([
    "This evening 18:00",
    "Tomorrow Tue 08:00",
    "Next week 4 Jan",
  ]);
  expect(offered(at(27, 17, 30))).toEqual(["Tomorrow Mon 08:00"]);
  expect(offered(at(31, 2))).toEqual([
    "This morning 08:00",
    "This evening 18:00",
    "Tomorrow Fri 08:00",
    "Next week Mon 08:00",
  ]);
});

it("fills a time field on this device's clock", () => {
  expect(fieldTime(at(28, 9, 5))).toBe("2026-12-28T09:05");
});
