import { expect, it, vi } from "vite-plus/test";
import type { AgentRow } from "../clients/pi-roam/agent-row.ts";
import { isMissed, isOff, isStuck, receiptOf, toldRun } from "../clients/pi-roam/schedule-label.ts";
import type { ScheduleRow } from "../clients/pi-roam/schedule-label.ts";
import { dayOf } from "../web/days.ts";
import { fieldTime, nextMorning, untilChoices } from "../web/later.ts";
import { amissWords, nextWords, scheduledCount, timelineOf } from "../web/scheduled.ts";
import { fc } from "./property.ts";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const day = fc.constantFrom(
  ["Europe/London", "2027-03-28"],
  ["Europe/London", "2027-10-31"],
  ["Australia/Lord_Howe", "2027-04-04"],
  ["America/New_York", "2027-11-07"],
  ["America/Nuuk", "2027-03-28"],
  ["Pacific/Chatham", "2027-09-26"],
  ["Asia/Kathmandu", "2028-02-29"],
  ["Pacific/Kiritimati", "2027-12-31"],
);
const clock = fc.oneof(fc.nat(1439), fc.constantFrom(0, 1, 420, 1020, 1439));

it("Later, Yesterday and failure notices use local calendar dates even on short and long days", async () => {
  await fc.assert(
    fc.property(day, clock, ([zone, date], minutes) => {
      vi.stubEnv("TZ", zone);
      try {
        const today = Temporal.PlainDate.from(date);
        const at = (days: number, hour: number, minute = 0) =>
          today.add({ days }).toZonedDateTime({ timeZone: zone, plainTime: { hour, minute } })
            .epochMilliseconds;
        const now = at(0, Math.floor(minutes / 60), minutes % 60);
        const choices = untilChoices(now).map((one) => one.at);
        expect(choices).toEqual([...new Set(choices)].toSorted((a, b) => a - b));
        expect(choices).toContain(at(1, 8));
        expect(nextMorning(now)).toBe(at(1, 8));
        for (const choice of choices) {
          expect(choice).toBeGreaterThan(now + HOUR);
          expect(new Date(fieldTime(choice)).getTime()).toBe(choice);
        }
        const yesterday = at(-1, 12);
        expect(dayOf(now, new Date(now))).toBe("Today");
        expect(dayOf(yesterday, new Date(now))).toBe("Yesterday");
        expect(dayOf(at(-7, 0), new Date(now))).toBe("Last 7 days");
        const row = {
          id: "check",
          message: "Look",
          time: { everyMinutes: 1440 },
          nextAt: at(1, 12),
        };
        expect(amissWords({ ...row, last: { at: yesterday, result: "failed" } }, now)).toBe(
          "Failed yesterday",
        );
      } finally {
        vi.unstubAllEnvs();
      }
    }),
  );
});

it("every surface agrees about a missed or stuck run, including the last millisecond of script time", async () => {
  await fc.assert(
    fc.property(
      fc.nat(1440),
      fc.boolean(),
      fc.boolean(),
      fc.integer({ min: -1, max: 1 }),
      (maxMinutes, isPaused, isStarted, offset) => {
        const nextAt = Date.UTC(2028, 1, 29, 0);
        const now = nextAt + (30 + maxMinutes) * MINUTE + offset;
        const job: ScheduleRow = {
          id: "probe",
          time: { everyMinutes: 60 },
          message: "Look",
          nextAt,
          ...(isStarted && { startedAt: nextAt }),
          isPaused,
          maxMinutes,
        };
        const recent = {
          ...job,
          id: "recent",
          nextAt: now + HOUR,
          startedAt: undefined,
          last: { at: now, result: "quiet" },
        };
        const missed = !isPaused && offset === 1;
        const stuck = missed && isStarted;
        expect(isMissed(job, now)).toBe(missed);
        expect(isStuck(job, now)).toBe(stuck);
        expect(isOff([recent, job], now)).toBe(missed);
        expect(toldRun([recent, job], now)).toBe(missed ? job : recent);
        expect(nextWords(job, now)).toBe(
          isPaused ? "Paused" : stuck ? "Stuck" : isStarted ? "Running" : missed ? "Missed" : "Due",
        );
        expect(amissWords(job, now) !== undefined).toBe(missed);
        expect(receiptOf(job, now) !== undefined).toBe(missed);
      },
    ),
  );
});

const entry = fc.record({
  kind: fc.constantFrom(
    "later",
    "worker",
    "github",
    "check",
    "helper",
    "paused",
    "once",
    "daily",
    "often",
    "ran",
  ),
  access: fc.constantFrom("own", "own", "own", "other", "archived"),
  delay: fc.integer({ min: 1, max: 5 * 1440 }),
});

it("Scheduled lists each visible item once, orders the day and counts just the unfolded items in the menu", async () => {
  await fc.assert(
    fc.property(fc.array(entry), clock, (entries, minute) => {
      const now = new Date(2027, 9, 31, 0, minute).getTime();
      const today = new Date(now).toDateString();
      const tomorrow = new Date(2027, 9, 32).toDateString();
      const expected = new Map<string, string>();
      const agents = entries.map(({ kind, access, delay }, index): AgentRow => {
        const id = String(index);
        const at = now + delay * MINUTE;
        const date = new Date(at).toDateString();
        const part = date === today ? "today" : date === tomorrow ? "tomorrow" : "ahead";
        const agent: AgentRow = {
          id,
          name: `Agent ${id}`,
          task: "Look",
          model: "sample/model",
          status: "idle",
          createdAt: now - 3 * HOUR,
          updatedAt: now - 2 * HOUR,
          pendingApprovals: 0,
          usageCost: 0,
          ...(access === "archived" && { archivedAt: now }),
          ...(access === "other" && { access: "view" }),
        };
        const job = {
          id: "daily",
          message: "Look",
          time: { at: "12:00", timeZone: "UTC" },
          nextAt: at,
        };
        const add = (section: string, fields: Partial<AgentRow>) => {
          if (access === "own") {
            expected.set(id, section);
          }
          return { ...agent, ...fields };
        };
        switch (kind) {
          case "github":
            return { ...agent, watches: ["https://github.com/example/tools/pull/5"] };
          case "worker":
            return add("fails", {
              watches: ["https://dash.cloudflare.com/test/workers/services/view/api/production"],
            });
          case "later":
            return add(part, { later: { at: now, until: at } });
          case "paused":
            return add("paused", { schedules: [{ ...job, isPaused: true }] });
          case "check":
            return { ...agent, schedules: [{ ...job, time: { everyMinutes: 5 } }] };
          case "often":
            return add("often", {
              schedules: [{ ...job, name: "Check", time: { everyMinutes: 5 } }],
            });
          case "helper":
            return add("checks", {
              parentId: "root",
              schedules: [{ ...job, time: { everyMinutes: 90 } }],
            });
          case "once":
            return add(part, { schedules: [{ ...job, time: { once: at } }] });
          case "ran":
            return add("today", {
              schedules: [{ ...job, nextAt: at + 48 * HOUR, last: { at: now, result: "woke" } }],
            });
          default:
            return add(part, { schedules: [job] });
        }
      });
      const parts = timelineOf(agents, now);
      const listed = parts.flatMap((part) =>
        part.slots.map(({ entry }) => [entry.agent.id, part.name] as const),
      );
      expect(listed).toHaveLength(expected.size);
      expect(new Map(listed)).toEqual(expected);
      expect(scheduledCount(agents, now)).toBe(
        parts.filter((part) => !part.isFolded).flatMap((part) => part.slots).length,
      );
      const times =
        parts.find((part) => part.name === "today")?.slots.map((slot) => slot.at ?? Infinity) ?? [];
      expect(times).toEqual(times.toSorted((a, b) => a - b));
    }),
  );
});
