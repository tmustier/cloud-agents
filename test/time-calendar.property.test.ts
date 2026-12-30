import { expect, it, vi } from "vite-plus/test";
import { scheduleLabel } from "../clients/pi-roam/shared/schedule-label.ts";
import { nextRun } from "../src/job-spec.ts";
import { nextDue, parseNewSchedule } from "../src/schedule.ts";
import { fc } from "./property.ts";

const MINUTE = 60_000;
const DAY = 1440 * MINUTE;
const DAYS = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];
const dateOf = (wall: number) => new Date(wall).toISOString().slice(0, 10);
const weekday = (wall: number) => new Date(wall).getUTCDay();
const minute = fc.integer({ min: 0, max: 59 });
const zone = fc.constantFrom("UTC", ...Intl.supportedValuesOf("timeZone"));
const instant = fc.integer({ min: Date.UTC(2000, 0, 1), max: Date.UTC(2099, 11, 31) });
const transitions = fc.constantFrom(
  ["Europe/London", "2027-03-28T01"],
  ["Europe/London", "2027-10-31T01"],
  ["America/New_York", "2027-03-14T02"],
  ["America/New_York", "2027-11-07T01"],
  ["Australia/Lord_Howe", "2027-04-04T01"],
  ["Australia/Lord_Howe", "2027-10-03T02"],
  ["Pacific/Chatham", "2027-09-26T03"],
  ["America/Nuuk", "2027-03-27T23"],
  ["Pacific/Apia", "2011-12-30T12"],
  ["America/St_Johns", "2010-11-07T00"],
  ["Asia/Kathmandu", "2028-02-29T00"],
  ["Pacific/Kiritimati", "2027-12-31T23"],
);
const localTime = fc.oneof(
  fc.tuple(zone, instant),
  fc
    .tuple(transitions, minute)
    .map(([[place, hour], m]) => [place, Date.parse(`${hour}:00Z`) + m * MINUTE] as const),
);

it("one-off, daily and weekly alarms agree with the local calendar across gaps and folds", async () => {
  await fc.assert(
    fc.property(localTime, fc.array(fc.nat(6)), fc.nat(2 * DAY), ([timeZone, wall], more, late) => {
      vi.stubEnv("TZ", timeZone);
      try {
        const at = new Date(wall).toISOString().slice(11, 16);
        const on = (day: number) => new Date(`${dateOf(day)}T${at}`).getTime();
        const due = on(wall);
        const when = { message: "Look", at };
        const once = parseNewSchedule({ ...when, date: dateOf(wall) }, timeZone, due - 1);
        expect(once.nextAt).toBe(due);
        expect(nextDue(once.time, due)).toBeUndefined();
        const days = [weekday(wall), ...more];
        const weekly = parseNewSchedule(
          { ...when, days: days.map((d) => DAYS[d] ?? "") },
          timeZone,
          due - 1,
        );
        const daily = parseNewSchedule({ ...when, time_zone: timeZone }, "UTC", due - 1);
        const calendar = Array.from({ length: 12 }, (_, i) => wall + i * DAY);
        for (const after of [due - 1, due, due + late]) {
          const future = calendar.filter((day) => on(day) > after);
          const first = (allowed: Array<number>) =>
            future.filter((day) => allowed.includes(weekday(day))).map(on)[0];
          expect(nextDue(weekly.time, after)).toBe(first(days));
          expect(nextDue(daily.time, after)).toBe(future.map(on)[0]);
          expect(nextRun({ at, timeZone, weekday: weekday(wall) }, after)).toBe(
            first([weekday(wall)]),
          );
        }
      } finally {
        vi.unstubAllEnvs();
      }
    }),
  );
});

it("the displayed days, time and place describe the schedule the Worker accepted", async () => {
  const localClock = new Intl.DateTimeFormat("en-GB", {
    timeZone: "UTC",
    weekday: "short",
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  });
  await fc.assert(
    fc.property(
      instant,
      zone,
      fc.array(fc.constantFrom(...DAYS), { minLength: 1 }),
      fc.boolean(),
      (now, timeZone, days, local) => {
        const at = new Date(now).toISOString().slice(11, 16);
        const schedule = parseNewSchedule({ message: "Look", days, at }, timeZone, now);
        const reader = local ? timeZone : timeZone === "UTC" ? "Asia/Tokyo" : "UTC";
        const label = scheduleLabel(schedule, "en", reader);
        const [when, clock] = label.split(" at ");
        const where = local ? "" : ` (${timeZone.split("/").at(-1)?.replaceAll("_", " ")})`;
        expect(clock).toBe(at + where);
        const shown =
          when === "Daily"
            ? DAYS
            : when === "Weekdays"
              ? DAYS.slice(1, 6)
              : when?.toLowerCase().split(", ");
        expect(shown).toEqual(DAYS.filter((day) => days.includes(day)));
        for (const offset of DAYS.keys()) {
          const due = schedule.nextAt + offset * DAY;
          const once = scheduleLabel({ time: { once: due } }, "en", reader);
          const wall = Temporal.Instant.fromEpochMilliseconds(due).toZonedDateTimeISO(reader);
          const displayed = Date.UTC(wall.year, wall.month - 1, wall.day, wall.hour, wall.minute);
          expect(once).toBe(localClock.format(displayed).replace(" at ", ", "));
        }
      },
    ),
  );
});

it("a delay preserves seconds; a repeating interval stays on its original minute grid however late the alarm", async () => {
  await fc.assert(
    fc.property(
      instant,
      fc.integer({ min: 1, max: 7 * 1440 }),
      fc.nat(366 * DAY),
      (now, minutes, delay) => {
        const period = minutes * MINUTE;
        const once = parseNewSchedule({ message: "Look", in_minutes: minutes }, "UTC", now);
        expect(once.nextAt).toBe(now + period);
        expect(nextDue(once.time, now + period)).toBeUndefined();
        const repeat = parseNewSchedule({ message: "Look", every_minutes: minutes }, "UTC", now);
        const origin = now - (now % MINUTE);
        expect(repeat.nextAt).toBe(origin + period);
        const after = now + delay;
        const next = nextDue(repeat.time, after);
        if (next === undefined) {
          throw new Error("Repeating schedule ended");
        }
        expect(next).toBeGreaterThan(after);
        expect(next - period).toBeLessThanOrEqual(after);
        expect((next - origin) % period).toBe(0);
        expect(nextDue(repeat.time, next - 1)).toBe(next);
        expect(nextDue(repeat.time, next)).toBe(next + period);
      },
    ),
  );
});
