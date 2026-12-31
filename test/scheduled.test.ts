import { describe, expect, it, vi } from "vite-plus/test";
import type { AgentRow } from "../clients/pi-roam/shared/agent-row.ts";
import type { ScheduleRow } from "../clients/pi-roam/shared/schedule-label.ts";
import {
  amissWords,
  countdown,
  gapWords,
  gistOf,
  lineAfter,
  lineOf,
  lookWords,
  nextWords,
  scheduledCount,
  oftenWords,
  timelineOf,
  titleOf,
  whenOf,
} from "../web/scheduled.ts";
import type { Entry, Slot } from "../web/scheduled.ts";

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

const ownOf = (entry: Entry): Partial<AgentRow> =>
  entry.kind === "job" ? { schedules: [entry.row] } : {};

const slot = (entry: Entry): Slot => {
  const found = timelineOf([{ ...entry.agent, ...ownOf(entry) }], NOW)[0]?.slots[0];
  if (found === undefined) {
    throw new Error("It isn't scheduled");
  }
  return found;
};

const inDays = (days: number) => {
  const at = new Date(2026, 11, 28 + days, 9).getTime();
  return { time: { once: at }, nextAt: at };
};

const said = (more: Partial<ScheduleRow>) => {
  const one = slot(job({ name: "Bills", ...more }));
  return [whenOf(one, NOW), lineOf(one, NOW)?.text];
};

describe("what runs by itself", () => {
  it("follows the day, then what is ahead and what has no one time, without an agent's checks on its own work", () => {
    const at = (hours: number) => ({
      time: { once: NOW + hours * HOUR },
      nextAt: NOW + hours * HOUR,
    });
    const agents = [
      agent("a", {
        updatedAt: NOW,
        schedules: [
          row("evening", { nextAt: NOW + 9 * HOUR }),
          // It ran today, so that its place is there and not in tomorrow.
          row("morning", {
            nextAt: NOW + 20 * HOUR,
            last: { at: NOW - 4 * HOUR + 60_000, result: "quiet" },
          }),
          row("new", { nextAt: NOW + 21 * HOUR }),
          row("missed", { nextAt: NOW - 3 * HOUR }),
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
    const parts = timelineOf(agents, NOW).map(({ heading, slots }) => [
      heading,
      slots.map(({ entry }) => (entry.kind === "job" ? entry.row.id : entry.agent.id)),
    ]);
    expect(parts).toEqual([
      ["Through the day", ["kept", "hourly"]],
      ["Today", ["morning", "missed", "weekly", "daily", "putOff", "evening"]],
      ["Tomorrow", ["new"]],
      ["Later", ["report", "one", "someDay"]],
      ["When something fails", ["keeper"]],
      ["Paused", ["off"]],
      ["Agents’ own checks", ["retry", "back"]],
    ]);
    expect(timelineOf(agents, NOW).filter(({ isFolded }) => isFolded)).toHaveLength(1);
  });

  it("carries the line on past today, breaking it where whole days have nothing in them", () => {
    const agents = [
      agent("a", {
        schedules: [
          row("tonight", { nextAt: NOW + 6 * HOUR }),
          row("tomorrow", inDays(1)),
          row("friday", inDays(4)),
          row("saturday", inDays(5)),
          row("month", inDays(40)),
        ],
      }),
      agent("someDay", { later: { at: NOW } }),
    ];
    const { line, timeless } = lineAfter(timelineOf(agents, NOW), NOW + 6 * HOUR, NOW);
    expect(
      line.map((stretch) =>
        stretch.kind === "slot"
          ? stretch.slot.entry.kind === "job"
            ? stretch.slot.entry.row.id
            : ""
          : stretch.kind === "gap"
            ? gapWords(stretch.days)
            : stretch.heading,
      ),
    ).toEqual([
      "Tomorrow",
      "tomorrow",
      "Later",
      "3 days",
      "friday",
      "saturday",
      "5 weeks",
      "month",
    ]);
    expect(timeless.map(({ entry }) => entry.agent.id)).toEqual(["someDay"]);
    expect([gapWords(2), gapWords(13), gapWords(14), gapWords(61)]).toEqual([
      "2 days",
      "13 days",
      "2 weeks",
      "2 months",
    ]);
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
  });

  it("says when in one short word, and the rest in one line", () => {
    expect(said({ nextAt: NOW + HOUR })).toEqual(["13:00", "Every day"]);
    expect(said({ nextAt: NOW })).toEqual(["12:00", "Due now · every day"]);
    expect(said(inDays(1))).toEqual(["09:00", "Costs"]);
    expect(said(inDays(5))).toEqual(["Sat", "09:00 · Costs"]);
    expect(said(inDays(7))).toEqual(["4 Jan", "09:00 · Costs"]);
    expect(said({ time: { everyMinutes: 120 }, nextAt: NOW + HOUR })).toEqual([
      "13:00",
      "Every 2 hours",
    ]);
    const ran = (result: string) => ({
      nextAt: NOW + 21 * HOUR,
      last: { at: NOW - 3 * HOUR + 60_000, result },
    });
    expect(said(ran("quiet"))).toEqual(["09:00", "Nothing new · every day"]);
    expect(said(ran("woke"))).toEqual(["09:00", "Done · every day"]);
    expect(said(ran("failed"))).toEqual(["09:00", "Failed today"]);
    expect(said({ nextAt: NOW - 24 * HOUR })).toEqual(["Sun", "Did not run yesterday"]);
    expect(said({ isPaused: true, nextAt: NOW - HOUR })).toEqual(["11:00", "Every day"]);
    expect(said({ name: undefined })[1]).toBe("Every day · Compare the two days");
  });

  it("counts down to the next one", () => {
    expect([1, 60_000, 74 * 60_000, 2 * HOUR].map((ms) => countdown(NOW + ms, NOW))).toEqual([
      "1 min",
      "1 min",
      "1 h 14 min",
      "2 h",
    ]);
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
  const { clockOf } = await import("../clients/pi-roam/shared/schedule-label.ts");
  const make = vi.spyOn(Intl, "DateTimeFormat");
  try {
    const noon = Date.UTC(2026, 10, 12, 12);
    expect(clockOf(noon, noon, "Asia/Tokyo")).toBe("21:00");
    expect(clockOf(noon + HOUR, noon, "Asia/Tokyo")).toBe("22:00");
    expect(clockOf(noon + 24 * HOUR, noon, "Asia/Tokyo")).toBe("Fri 13 Nov, 21:00");
    expect(make).toHaveBeenCalledTimes(1);
    expect(clockOf(noon, noon, "UTC")).toBe("12:00");
    expect(make).toHaveBeenCalledTimes(2);
  } finally {
    make.mockRestore();
  }
});

it("counts in the menu what Scheduled shows, without a helper's own checks", () => {
  const agents = [
    agent("a", { later: { at: NOW, until: NOW + 500 } }),
    agent("b", { schedules: [row("b", { nextAt: NOW })] }),
    agent("c", {
      parentId: "b",
      schedules: [row("c", { time: { everyMinutes: 90 }, nextAt: NOW + 1000 })],
    }),
  ];
  expect(scheduledCount(agents, NOW)).toBe(2);
  expect(scheduledCount(agents, NOW + 500)).toBe(1);
});

it("says a day and time alike where the browser puts a word between them, as Safari does", async () => {
  const { clockOf } = await import("../clients/pi-roam/shared/schedule-label.ts");
  const DateTimeFormat = vi.fn(function SafariFormat() {
    return { format: () => "Wed 30 Dec at 17:27" };
  });
  vi.stubGlobal("Intl", { DateTimeFormat });
  try {
    expect(clockOf(NOW, NOW, "Asia/Seoul")).toBe("17:27");
  } finally {
    vi.unstubAllGlobals();
  }
});

it("says that a script runs, rather than that its agent looks again now", () => {
  const script = {
    time: { once: NOW - 19 * 60_000 },
    nextAt: NOW - 19 * 60_000,
    script: "npm run release",
    maxMinutes: 120,
  };
  const release = row("release", { ...script, startedAt: NOW - 18 * 60_000 });
  const check = row("check", { time: { everyMinutes: 2 }, script: "tail log", nextAt: NOW - 1 });
  expect(lookWords([check, release], NOW)).toBe("Running a script since 11:42");
  // One that only just began may be a look of a second, and one that has not begun is due.
  expect(lookWords([{ ...check, startedAt: NOW - 1000 }], NOW)).toBe("Looks again now");
  expect(lookWords([row("late", script)], NOW)).toBe("Looks again now");
  expect(lookWords([row("later", { nextAt: NOW + 5 * 60_000 }), row("next")], NOW)).toBe(
    "Looks again in 5 min",
  );
  expect(lookWords([], NOW)).toBeUndefined();
});
