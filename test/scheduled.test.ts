import { describe, expect, it, vi } from "vite-plus/test";
import type { AgentRow } from "../clients/pi-roam/agent-row.ts";
import type { ScheduleRow } from "../clients/pi-roam/schedule-label.ts";
import {
  amissWords,
  gistOf,
  nextWords,
  nextChange,
  scheduledCount,
  oftenWords,
  timelineOf,
  titleOf,
  whenOf,
} from "../web/scheduled.ts";
import type { Entry } from "../web/scheduled.ts";

const NOW = new Date(2026, 11, 28, 12).getTime();
const HOUR = 3_600_000;
const row = (id: string, more: Partial<ScheduleRow> = {}): ScheduleRow => ({
  id,
  time: { at: "09:10", timeZone: "Europe/London" },
  message: "Look",
  nextAt: NOW + HOUR,
  ...more,
});
const agent = (id: string, more: Partial<AgentRow>): AgentRow => ({
  id,
  name: id,
  owner: "ada",
  task: id,
  model: "anthropic/claude-opus-5-5",
  createdAt: 0,
  updatedAt: 0,
  status: "idle",
  pendingApprovals: 0,
  usageCost: 0,
  ...more,
});

const often = (all: number) => ({ time: { everyMinutes: 30 }, runs: { all, woke: 0 } });

const job = (more: Partial<ScheduleRow>): Entry => ({
  kind: "job",
  agent: agent("Costs", {}),
  row: row("a", { message: "Compare the two days (UTC). Then report.", ...more }),
});

describe("what runs by itself", () => {
  it("puts what repeats by how often it does, then what comes once, without an agent's checks on its own work", () => {
    const at = (hours: number) => ({
      time: { once: NOW + hours * HOUR },
      nextAt: NOW + hours * HOUR,
    });
    const agents = [
      agent("a", {
        updatedAt: NOW,
        schedules: [
          row("evening", { nextAt: NOW + 9 * HOUR }),
          // Due tomorrow, and still the first of the day.
          row("morning", { nextAt: NOW + 20 * HOUR }),
          row("check", often(3)),
          row("again", at(1)),
          row("hourly", { time: { everyMinutes: 60 }, nextAt: NOW + 1 }),
          row("kept", { ...often(60), nextAt: NOW + 2 * HOUR }),
          row("weekly", { time: { at: "09:00", timeZone: "UTC", days: [1] } }),
          row("one", at(72)),
          row("off", { isPaused: true, nextAt: NOW + 2 * HOUR }),
        ],
        watches: ["https://github.com/o/r/pull/1"],
      }),
      agent("helper", {
        parentId: "a",
        schedules: [
          row("retry", often(60)),
          row("back", at(30)),
          row("report", { ...at(40), name: "Report" }),
          row("daily", { nextAt: NOW + 3 * HOUR }),
        ],
      }),
      agent("putOff", { later: { at: NOW, until: NOW + 3 * HOUR } }),
      agent("someDay", { later: { at: NOW } }),
      agent("keeper", {
        watches: ["https://dash.cloudflare.com/x/workers/services/view/api/production"],
      }),
      agent("gone", { schedules: [row("archived")], archivedAt: 1 }),
      agent("theirs", { schedules: [row("shared")], access: "view" }),
    ];
    const parts = timelineOf(agents, NOW).map(({ heading, entries }) => [
      heading,
      entries.map((entry) => (entry.kind === "job" ? entry.row.id : entry.agent.id)),
    ]);
    expect(parts).toEqual([
      ["Through the day", ["kept", "hourly"]],
      ["Every day", ["morning", "off", "daily", "evening"]],
      ["Some days", ["weekly"]],
      ["Coming up", ["putOff", "report", "one", "someDay"]],
      ["When something fails", ["keeper"]],
      ["Agents’ own checks", ["retry", "back"]],
    ]);
    expect(timelineOf(agents, NOW).filter(({ isFolded }) => isFolded)).toHaveLength(1);
  });

  it("calls a job by its name, else by its thread when it repeats and by its instructions when it comes once", () => {
    const once = { time: { once: NOW + 30 * HOUR }, nextAt: NOW + 30 * HOUR };
    expect(titleOf(job({}))).toEqual({ title: "Costs", detail: "Compare the two days" });
    expect(titleOf(job(once))).toEqual({ title: "Compare the two days", detail: "Costs" });
    expect(titleOf(job({ name: "Bills" })).title).toBe("Bills");
    expect(titleOf(job({ ...once, name: "Bills" }))).toEqual({ title: "Bills", detail: "Costs" });
    expect(gistOf("Now, look at release 1.2 of it: all")).toBe("Now, look at release 1.2 of it");
    expect(gistOf("Delete the test Worker, if it is there")).toBe("Delete the test Worker");
    expect(gistOf("One line\nand more")).toBe("One line");

    expect(whenOf(job(once), NOW)).toEqual({ time: "18:00", days: "Tomorrow" });
    expect(whenOf(job({ nextAt: NOW }), NOW)).toEqual({ time: "12:00" });
    expect(whenOf(job({ time: { everyMinutes: 120 } }), NOW)).toEqual({ time: "2 hours" });
    expect(whenOf(job({ time: { everyMinutes: 2880 }, nextAt: NOW }), NOW)).toEqual({
      time: "12:00",
      days: "Every 2 days",
    });
    const inDays = (days: number) => {
      const at = new Date(2026, 11, 28 + days, 9).getTime();
      return whenOf(job({ time: { once: at }, nextAt: at }), NOW)?.days;
    };
    expect([0, 1, 6, 7].map(inDays)).toEqual(["Today", "Tomorrow", "Sun", "4 Jan"]);
  });

  it("says how often, when next and what came of it", () => {
    expect(oftenWords(row("a"))).toBe("Every day");
    expect(
      oftenWords(row("a", { time: { at: "08:00", timeZone: "UTC", days: [1, 2, 3, 4, 5] } })),
    ).toBe("Weekdays");
    expect(oftenWords(row("a", { time: { at: "08:00", timeZone: "UTC", days: [0, 3] } }))).toBe(
      "Sun, Wed",
    );
    expect(oftenWords(row("a", { time: { everyMinutes: 30 } }))).toBe("Every 30 min");
    expect(oftenWords(row("a", { time: { everyMinutes: 120 } }))).toBe("Every 2 hours");
    expect(nextWords(row("a", { nextAt: NOW }), NOW)).toBe("Due");
    expect(nextWords(row("a", { nextAt: NOW - HOUR }), NOW)).toBe("Missed");
    expect(nextWords(row("a", { nextAt: NOW + 120_000 }), NOW)).toBe("in 2 min");
    expect(nextWords(row("a", { nextAt: NOW + 2 * HOUR }), NOW)).toBe("14:00");
    expect(nextWords(row("a", { isPaused: true }), NOW)).toBe("Paused");
    const last = (result: string) =>
      amissWords(row("a", { last: { at: NOW - HOUR, result } }), NOW);
    expect(last("failed")).toBe("Failed today");
    expect(last("woke")).toBeUndefined();
    expect(last("quiet")).toBeUndefined();
    expect(amissWords(row("a", { nextAt: NOW - 24 * HOUR }), NOW)).toBe("Did not run yesterday");
    expect(amissWords(row("a", { nextAt: NOW - 24 * HOUR, isPaused: true }), NOW)).toBeUndefined();
  });

  it("calls the previous local day yesterday across a 25-hour Sunday", () => {
    vi.stubEnv("TZ", "Europe/London");
    try {
      const now = Date.parse("2027-10-31T23:30:00Z");
      const last = { at: Date.parse("2027-10-30T11:00:00Z"), result: "failed" };
      expect(amissWords(row("a", { nextAt: now + HOUR, last }), now)).toBe("Failed yesterday");
    } finally {
      vi.unstubAllEnvs();
    }
  });
});

it("reuses the formatter for the same reader clock, switching zones without stale dates", async () => {
  const { clockOf } = await import("../clients/pi-roam/schedule-label.ts");
  const make = vi.spyOn(Intl, "DateTimeFormat");
  try {
    const noon = Date.UTC(2026, 10, 12, 12);
    expect(clockOf(noon, noon, "Asia/Tokyo")).toBe("21:00");
    expect(clockOf(noon + HOUR, noon, "Asia/Tokyo")).toBe("22:00");
    expect(make).toHaveBeenCalledTimes(1);
    expect(clockOf(noon, noon, "UTC")).toBe("12:00");
    expect(make).toHaveBeenCalledTimes(2);
  } finally {
    make.mockRestore();
  }
});

it("wakes Scheduled for a snooze, a missed job and midnight, not for every second in between", () => {
  const agents = [
    agent("a", { later: { at: NOW, until: NOW + 500 } }),
    agent("b", { schedules: [row("b", { nextAt: NOW })] }),
    agent("c", {
      parentId: "b",
      schedules: [row("c", { time: { everyMinutes: 90 }, nextAt: NOW + 1000 })],
    }),
  ];
  const parts = timelineOf(agents, NOW);
  expect(scheduledCount(agents, NOW)).toBe(2);
  expect(nextChange(parts, NOW)).toBe(NOW + 500);
  expect(scheduledCount(agents, NOW + 500)).toBe(1);
  expect(nextChange(parts, NOW + 500)).toBe(NOW + HOUR / 2 + 1);
  expect(nextChange(parts, NOW + HOUR)).toBe(NOW + 12 * HOUR);
});
