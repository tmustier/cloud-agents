import { expect, it } from "vite-plus/test";
import { paceOf } from "../src/cloudflare-costs";
import type { MeterName } from "../src/cloudflare-costs";
import { costAlertOf, costKpis } from "../src/cost-alert";
import { alertsWithDefaults, USUAL_ALERTS } from "../src/cost-settings";
import type { CostActivity } from "../src/sessions";
import { fc } from "./property";

const week = ["12-26", "12-27", "12-28", "12-29", "12-30", "12-31"].map((day) => `2026-${day}`);
const DAY = "2027-01-01";

const costsOf = (entries: Array<[string, number]>) =>
  new Map(entries.map(([day, cost]) => [day, new Map([["containers", cost]])]));

const activityOf = (entries: Array<[string, number]>, idle: CostActivity[number]["idle"] = []) =>
  entries.map(([day, agentHours]) => ({ day, agentHours, idle: day === DAY ? idle : [] }));

const NO_GROWTH = { days: 7, gb: 0, monthly: 0 };
const pace = (projected: number) => ({ month: "2027-01", spent: 5, projected });

function alertOn(of: {
  costs: Array<[string, number]>;
  hours: Array<[string, number]>;
  idle?: CostActivity[number]["idle"];
  projected?: number;
  paceTold?: string;
  alerts?: Partial<typeof USUAL_ALERTS>;
}) {
  const alerts = { ...USUAL_ALERTS, ...of.alerts };
  const kpis = costKpis({
    day: DAY,
    costs: costsOf(of.costs),
    activity: activityOf(of.hours, of.idle),
    pace: pace(of.projected ?? 300),
    storage: NO_GROWTH,
    alerts,
  });
  return costAlertOf({
    kpis,
    jump: undefined,
    alerts,
    paceTold: of.paceTold,
    nameOf: (id) => `agent ${id}`,
  });
}

const usualWeek = (cost: number, hours: number) => ({
  costs: week.map((day): [string, number] => [day, cost]),
  hours: week.map((day): [string, number] => [day, hours]),
});

it("says nothing of a day as dear as usual for the work done, within the budget", () => {
  const { costs, hours } = usualWeek(20, 400);
  expect(alertOn({ costs: [...costs, [DAY, 12.82]], hours: [...hours, [DAY, 435]] })).toBe(
    undefined,
  );
  // The busiest day of the week is also the dearest, at the usual cost of an hour.
  expect(alertOn({ costs: [...costs, [DAY, 97]], hours: [...hours, [DAY, 1924]] })).toBe(undefined);
});

it("tells of an hour of work that cost more than it usually does, when the difference is worth it", () => {
  const { costs, hours } = usualWeek(20, 400);
  const dear = alertOn({ costs: [...costs, [DAY, 56]], hours: [...hours, [DAY, 276]] });
  expect(dear?.reasons).toEqual(["perHour"]);
  expect(dear?.needsAgent).toBe(true);
  expect(dear?.text).toBe(
    "Cloudflare cost $56.00 on 2027-01-01 at list price. An hour of agents' work cost $0.20, against $0.05 usually, over 276 agent-hours.",
  );
  // Three times as dear an hour, but only $1 more than usual in all.
  expect(alertOn({ costs: [...costs, [DAY, 1.5]], hours: [...hours, [DAY, 10]] })).toBe(undefined);
});

it("tells once a month that the month is on course to go over its budget", () => {
  const { costs, hours } = usualWeek(20, 400);
  const day: Array<[string, number]> = [[DAY, 20]];
  const over = alertOn({
    costs: [...costs, ...day],
    hours: [...hours, [DAY, 400]],
    projected: 450,
  });
  expect(over?.reasons).toEqual(["pace"]);
  expect(over?.text).toContain(
    "on course for $450 billed, over your budget of $400 ($5.00 so far)",
  );
  expect(over?.measures).toContain("on course for $450 at the last week's pace (budget $400)");
  expect(
    alertOn({
      costs: [...costs, ...day],
      hours: [...hours, [DAY, 400]],
      projected: 450,
      paceTold: "2027-01",
    }),
  ).toBe(undefined);
});

it("names idle sandboxes without an agent to find out why, unless agents may fix it", () => {
  const { costs, hours } = usualWeek(20, 400);
  const idle = [
    { agentId: "b", usd: 0.3, why: "busy" as const },
    { agentId: "a", usd: 2.5, why: "programs" as const },
  ];
  const of = {
    costs: [...costs, [DAY, 20] as [string, number]],
    hours: [...hours, [DAY, 400] as [string, number]],
    idle,
  };
  const told = alertOn(of);
  expect(told?.reasons).toEqual(["idle"]);
  expect(told?.needsAgent).toBe(false);
  expect(told?.text).toContain(
    "Idle sandboxes, up with no command or turn running, cost $2.80: agent a $2.50, kept up by programs left running; agent b $0.30, kept up by background programs using the CPU.",
  );
  expect(alertOn({ ...of, alerts: { then: "fix" } })?.needsAgent).toBe(true);
  expect(alertOn({ ...of, alerts: { idle: 3 } })).toBe(undefined);
});

const reading = (day: string, meter: MeterName, quantity: number) => ({ day, meter, quantity });

it("projects the month from the last week, after what the plan includes", () => {
  // 100,000 CPU-seconds a day for the first 10 days, of 22,500 included, at $0.00002 each.
  const daily = Array.from({ length: 10 }, (_, index) =>
    reading(`2027-01-${String(index + 1).padStart(2, "0")}`, "containerCpu", 100_000),
  );
  const { spent, projected } = paceOf("2027-01-10", daily);
  expect(spent).toBeCloseTo((10 * 100_000 - 22_500) * 0.00002 + 5, 6);
  expect(projected).toBeCloseTo((31 * 100_000 - 22_500) * 0.00002 + 5, 6);
  // Storage that grew 10 GB a day goes on growing: 170 GB on the 10th, 380 on the 31st.
  const stored = Array.from({ length: 8 }, (_, index) =>
    reading(`2027-01-${String(index + 3).padStart(2, "0")}`, "r2Storage", 100 + 10 * index),
  );
  const levels = Array.from({ length: 31 }, (_, index) => (index < 2 ? 0 : 100 + 10 * (index - 2)));
  const gbDays = levels.reduce((sum, gb) => sum + gb, 0) - 10 * 31;
  expect(paceOf("2027-01-10", stored).projected).toBeCloseTo((gbDays * 0.015) / 31 + 5, 6);
});

const january = (at: number) => `2027-01-${String(at).padStart(2, "0")}`;

it("never projects less than is spent, and on the month's last day projects what is spent", async () => {
  const meters: Array<MeterName> = [
    "containerMemory",
    "objectDuration",
    "r2Storage",
    "buildMinutes",
  ];
  await fc.assert(
    fc.property(
      fc.array(
        fc.record({
          date: fc.integer({ min: 1, max: 31 }),
          meter: fc.constantFrom(...meters),
          quantity: fc.double({ min: 0, max: 1e7, noNaN: true }),
        }),
      ),
      fc.integer({ min: 1, max: 31 }),
      (rows, date) => {
        const daily = rows
          .filter((row) => row.date <= date)
          .map(({ date: at, meter, quantity }) => reading(january(at), meter, quantity));
        const { spent, projected } = paceOf(january(date), daily);
        expect(projected).toBeGreaterThanOrEqual(spent - 1e-9);
        if (date === 31) {
          expect(projected).toBeCloseTo(spent, 9);
        }
      },
    ),
  );
});

it("raises only the day line that was the old default, in settings saved before the month could be set", () => {
  expect(alertsWithDefaults(undefined)).toEqual(USUAL_ALERTS);
  expect(alertsWithDefaults({ then: "report", times: 3, least: 3, day: 10 })).toEqual(USUAL_ALERTS);
  expect(alertsWithDefaults({ then: "fix", times: 3, least: 3, day: 25 })).toEqual({
    ...USUAL_ALERTS,
    then: "fix",
    day: 25,
  });
  expect(alertsWithDefaults({ ...USUAL_ALERTS, day: 10 }).day).toBe(10);
});
