import type { JsonObject } from "@earendil-works/pi-durable";
import { describe, expect, it } from "vite-plus/test";
import {
  isMissed,
  isOwnCheck,
  isStuck,
  receiptOf,
  runWords,
  scheduleLabel,
  toldRun,
} from "../clients/pi-roam/schedule-label.ts";
import type { ScheduleRow } from "../clients/pi-roam/schedule-label.ts";
import { nextDue, parseNewSchedule, resultOf, wakeText } from "../src/schedule.ts";
import type { Schedule } from "../src/schedule.ts";

const LONDON = "Europe/London";
// A Wednesday.
const NOW = Date.parse("2026-12-23T13:07:30Z");
const parse = (args: JsonObject) => parseNewSchedule({ message: "Look", ...args }, LONDON, NOW);
const iso = (at: number | undefined) => (at === undefined ? undefined : new Date(at).toISOString());

describe("when a schedule is due", () => {
  it("repeats from when it was made", () => {
    const { time, nextAt } = parse({ every_minutes: 45 });
    expect(iso(nextAt)).toBe("2026-12-23T13:52:00.000Z");
    expect(iso(nextDue(time, nextAt))).toBe("2026-12-23T14:37:00.000Z");
  });

  it("runs once after a while or on a day, in the owner's time zone", () => {
    const { time, nextAt } = parse({ in_minutes: 20 });
    expect(iso(nextAt)).toBe("2026-12-23T13:27:30.000Z");
    expect(nextDue(time, nextAt)).toBeUndefined();
    expect(iso(parse({ at: "09:00", date: "2027-07-01" }).nextAt)).toBe("2027-07-01T08:00:00.000Z");
  });

  it("runs on some weekdays, over the weekend and a change of the clocks", () => {
    const { time, nextAt } = parse({ at: "09:00", days: ["fri", "mon", "tue", "wed", "thu"] });
    expect(iso(nextAt)).toBe("2026-12-24T09:00:00.000Z");
    expect(iso(nextDue(time, Date.parse("2026-12-25T10:00:00Z")))).toBe("2026-12-28T09:00:00.000Z");
    expect(iso(nextDue(time, Date.parse("2027-03-26T10:00:00Z")))).toBe("2027-03-29T08:00:00.000Z");
  });

  it.each([
    ["America/New_York", "2027-03-14", "02:30", "07:30"],
    ["Europe/London", "2027-10-31", "01:30", "00:30"],
  ])(
    "moves through a gap or takes the first occurrence of a repeated hour in %s",
    (time_zone, date, at, utc) => {
      const expected = Date.parse(`${date}T${utc}:00Z`);
      expect(parse({ time_zone, at, date }).nextAt).toBe(expected);
      const { time } = parse({ time_zone, at, days: ["sun"] });
      expect(nextDue(time, expected - 1)).toBe(expected);
      expect(nextDue(time, expected)).toBeGreaterThan(expected + 24 * 3_600_000);
    },
  );

  it("refuses what it can't run", () => {
    const refused: Array<JsonObject> = [
      {},
      { every_minutes: 0 },
      { every_minutes: 5, at: "09:00" },
      { at: "9am" },
      { at: "09:00", time_zone: "Mars/Olympus" },
      { at: "09:00", days: ["monday"] },
      { at: "09:00", date: "2026-12-01" },
      { at: "09:00", date: "tomorrow" },
      { at: "09:00", date: "2027-02-29" },
      { at: "09:00", date: "2027-04" },
      { every_minutes: 5, message: " " },
    ];
    for (const args of refused) {
      expect(() => parse(args)).toThrow();
    }
  });
});

describe("a script", () => {
  const schedule: Schedule = {
    id: "s1",
    time: { everyMinutes: 5, offsetMinutes: 0 },
    message: "Tell me what is new",
    nextAt: 0,
  };

  it("wakes the agent only with something to say", () => {
    expect(resultOf({ exitCode: 0, output: " \n", errors: "a warning" })).toBe("quiet");
    expect(resultOf({ exitCode: 0, output: "new", errors: "" })).toBe("woke");
    expect(resultOf({ exitCode: 1, output: "", errors: "" })).toBe("failed");
  });

  it("passes on what it printed, or why it failed", () => {
    const news = wakeText(schedule, { exitCode: 0, output: "3 new\n", errors: "a warning" });
    expect(news).toContain("Tell me what is new");
    expect(news).toContain("3 new");
    expect(news).not.toContain("a warning");
    const failure = wakeText(schedule, { exitCode: 124, output: "", errors: "no route" });
    expect(failure).toContain("ran out of time");
    expect(failure).toContain("no route");
  });
});

it("labels a schedule briefly, naming the place only when the reader is elsewhere", () => {
  const label = (time: Parameters<typeof scheduleLabel>[0]["time"], reader = LONDON) =>
    scheduleLabel({ time }, "en", reader);
  expect(label({ everyMinutes: 10 })).toBe("Every 10 min");
  expect(label({ everyMinutes: 120 })).toBe("Every 2 h");
  const at = { at: "09:00", timeZone: LONDON };
  expect(label(at)).toBe("Daily at 09:00");
  expect(label({ ...at, days: [1, 2, 3, 4, 5] })).toBe("Weekdays at 09:00");
  expect(label({ ...at, days: [1, 4] })).toBe("Mon, Thu at 09:00");
  expect(label(at, "Asia/Tokyo")).toBe("Daily at 09:00 (London)");
  expect(label({ once: NOW })).toContain("23 Dec");
  expect(scheduleLabel({ time: { ...at, days: [2] } }, "de", LONDON)).toBe("Di um 09:00");
});

describe("what became of a schedule's last run", () => {
  const hour = 3_600_000;
  const row: ScheduleRow = {
    id: "s1",
    time: { everyMinutes: 60 },
    message: "Look",
    maxMinutes: 10,
    nextAt: NOW + hour / 2,
    last: { at: NOW - hour / 2, result: "quiet" },
  };

  it("is said with its time, and shorter in a list", () => {
    expect(receiptOf(row, NOW, LONDON)).toMatch(/^nothing new at \d\d:\d\d$/);
    expect(runWords(row, NOW, LONDON)).toBe("nothing new");
    const failed = { ...row, last: { at: NOW - 3 * 24 * hour, result: "failed" } };
    expect(receiptOf(failed, NOW, LONDON)).toMatch(/^the script failed at \w{3} \d+ \w+, /);
    expect(runWords({ ...row, last: { at: NOW, result: "woke" } }, NOW)).toBeUndefined();
  });

  it("is that it was missed once it is overdue by more than its script may take, unless it is paused", () => {
    expect(isMissed({ ...row, nextAt: NOW - 39 * 60_000 }, NOW)).toBe(false);
    const missed = { ...row, nextAt: NOW - 41 * 60_000 };
    expect(isMissed(missed, NOW)).toBe(true);
    expect(receiptOf(missed, NOW, LONDON)).toMatch(/^missed the run of /);
    expect(isMissed({ ...missed, isPaused: true }, NOW)).toBe(false);
    expect(toldRun([row, missed], NOW)).toBe(missed);
    expect(toldRun([{ ...row, last: undefined }, row], NOW)).toBe(row);
  });

  it("distinguishes a stuck in-progress run from a missed one, and does not call a newly started run stuck", () => {
    const runningFresh = { ...row, nextAt: NOW - 41 * 60_000, startedAt: NOW - 5 * 60_000 };
    expect(isMissed(runningFresh, NOW)).toBe(false);
    expect(isStuck(runningFresh, NOW)).toBe(false);
    const stuck = { ...row, nextAt: NOW - 41 * 60_000, startedAt: NOW - 41 * 60_000 };
    expect(isMissed(stuck, NOW)).toBe(true);
    expect(isStuck(stuck, NOW)).toBe(true);
    expect(receiptOf(stuck, NOW, LONDON)).toMatch(/^stuck since /);
    expect(runWords(stuck, NOW, LONDON)).toMatch(/^stuck since /);
  });

  it("recognises a helper's unnamed short-interval or one-shot check", () => {
    expect(isOwnCheck({ parentId: "p" }, { time: { everyMinutes: 2 } })).toBe(true);
    expect(isOwnCheck({ parentId: "p" }, { time: { once: NOW } })).toBe(true);
    expect(isOwnCheck({ parentId: "p" }, { name: "Named", time: { everyMinutes: 2 } })).toBe(false);
    expect(isOwnCheck({ parentId: "p" }, { time: { everyMinutes: 1440 } })).toBe(false);
    expect(isOwnCheck({}, { time: { everyMinutes: 2 } })).toBe(false);
  });
});
