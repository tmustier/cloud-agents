import { describe, expect, it, vi } from "vite-plus/test";
import type { AgentRow } from "../clients/pi-roam/agent-row.ts";
import type { ScheduleRow } from "../clients/pi-roam/schedule-label.ts";
import { lastWords, nextDue, nextWords, oftenWords, timelineOf } from "../web/scheduled.ts";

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

describe("what runs by itself", () => {
  it("puts what starts by itself under the day it is due, without an agent's checks on its own work", () => {
    const agents = [
      agent("a", {
        updatedAt: NOW,
        schedules: [
          row("tonight", { nextAt: NOW + 9 * HOUR }),
          row("soon"),
          row("check", often(3)),
          row("again", { time: { once: NOW + HOUR } }),
          row("kept", { ...often(60), nextAt: NOW + 2 * HOUR }),
          row("named", { ...often(3), name: "Watch fares", nextAt: NOW + 20 * HOUR }),
          row("one", { time: { once: NOW + 72 * HOUR }, nextAt: NOW + 72 * HOUR }),
          row("off", { isPaused: true }),
        ],
        watches: ["https://github.com/o/r/pull/1"],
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
      ["Today", ["soon", "kept", "putOff", "tonight"]],
      ["Tomorrow", ["named"]],
      ["Later", ["one", "someDay"]],
      ["Paused", ["off"]],
      ["Always on", ["keeper"]],
    ]);
    expect(nextDue(agents, NOW)).toBe(NOW + HOUR);
    expect(nextDue([], NOW)).toBeUndefined();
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
    const last = (result: string, script?: string) =>
      lastWords(row("a", { last: { at: NOW - HOUR, result }, script }), NOW);
    expect(last("failed")).toEqual({ text: "failed today, its agent was told", isAmiss: true });
    expect(last("woke", "ls")?.text).toBe("found something today");
    expect(last("woke")?.text).toBe("ran today");
    expect(last("quiet", "ls")?.text).toBe("nothing new");
    expect(lastWords(row("a", { nextAt: NOW - 24 * HOUR }), NOW)).toEqual({
      text: "did not run yesterday",
      isAmiss: true,
    });
  });

  it("calls the previous local day yesterday across a 25-hour Sunday", () => {
    vi.stubEnv("TZ", "Europe/London");
    try {
      const now = Date.parse("2027-10-31T23:30:00Z");
      const last = { at: Date.parse("2027-10-30T11:00:00Z"), result: "woke" };
      expect(lastWords(row("a", { nextAt: now + HOUR, last }), now)?.text).toBe("ran yesterday");
    } finally {
      vi.unstubAllEnvs();
    }
  });
});
