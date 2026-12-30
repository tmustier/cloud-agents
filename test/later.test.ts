import { expect, it } from "vite-plus/test";
import { dueWords, fieldTime, untilChoices } from "../web/later.ts";

const at = (day: number, hour: number, minute = 0) =>
  new Date(2026, 11, day, hour, minute).getTime();
const offered = (now: number) =>
  untilChoices(now).map((choice) => `${choice.label} ${dueWords(choice.at, now)}`);

it("offers the next evening and mornings, and none twice or about to come", () => {
  expect(offered(at(28, 9))).toEqual([
    "In 3 hours 12:00",
    "This evening 18:00",
    "Tomorrow Tue 08:00",
    "Next week 4 Jan",
  ]);
  expect(offered(at(27, 17, 30))).toEqual(["In 3 hours 20:30", "Tomorrow Mon 08:00"]);
  expect(offered(at(31, 2))).toEqual([
    "This morning 08:00",
    "This evening 18:00",
    "Tomorrow Fri 08:00",
    "Next week Mon 08:00",
  ]);
});

it("offers a while from now for the rest of the day, unless that is about a time with a name", () => {
  const isOffered = (hour: number, minute = 0) =>
    untilChoices(at(28, hour, minute)).some(({ name }) => name === "while");
  expect(offered(at(28, 7, 41))[0]).toBe("In 3 hours 10:45");
  expect([4, 9, 13, 16, 20].map((hour) => isOffered(hour))).toEqual([
    false,
    true,
    true,
    true,
    true,
  ]);
  expect([isOffered(14, 30), isOffered(15), isOffered(21), isOffered(23)]).toEqual([
    false,
    false,
    false,
    false,
  ]);
});

it("fills a time field on this device's clock", () => {
  expect(fieldTime(at(28, 9, 5))).toBe("2026-12-28T09:05");
});
