import { DatabaseSync } from "node:sqlite";
import { expect, it } from "vite-plus/test";
import { parsePrice } from "../src/bills.ts";
import {
  longestSleep,
  parseCostSettings,
  USUAL_ALERTS,
  USUAL_CACHE_ALERTS,
  USUAL_SLEEP,
  USUAL_WARMTH,
} from "../src/cost-settings.ts";
import { nodeSql } from "./node-sql.ts";
import { Control, fake, nodeState } from "./node-worker.ts";
import { fc } from "./property.ts";

const minutes = fc.oneof(
  fc.constantFrom(1, 60, 61, 1440, 1441),
  fc.integer({ min: 1, max: 100_000_000_000 }),
);
const amount = fc.nat().map((cents) => cents / 100);
const change = fc.record({
  part: fc.constantFrom("alerts", "sleep", "both", "bad alert", "bad sleep", "bad cache"),
  cache: fc.record({
    then: fc.constantFrom("fix", "report", "nothing"),
    below: fc.integer({ min: 0, max: 100 }),
    least: amount,
  }),
  sleep: fc.record({ quiet: minutes, programs: minutes, used: minutes }),
  alerts: fc.record({
    then: fc.constantFrom("fix", "report", "nothing"),
    times: amount.map((x) => x + 1),
    day: amount,
    least: amount,
    month: amount,
    perHour: amount.map((x) => x + 1),
    idle: amount,
  }),
  invalid: fc.constantFrom(-1, "2", false, null, [], {}),
});

it("writes complete cost settings or nothing, and leaves what was not changed alone on restart", async () => {
  const env = fake<Env>({ OWNER: "ada", TIME_ZONE: "UTC" });
  using database = new DatabaseSync(":memory:");
  const sql = nodeSql(database);
  await fc.assert(
    fc.property(fc.array(change, { minLength: 1 }), (changes) => {
      const state = nodeState("control", sql);
      const control = new Control(state, env);
      const expected = {
        alerts: USUAL_ALERTS,
        sleep: USUAL_SLEEP,
        cache: USUAL_CACHE_ALERTS,
        warm: USUAL_WARMTH,
      };
      for (const { part, sleep, alerts, cache, invalid } of changes) {
        const next = parseCostSettings({
          ...(part !== "sleep" && {
            alerts: part === "bad alert" ? { ...alerts, day: invalid } : alerts,
          }),
          ...(part !== "alerts" && {
            sleep: part === "bad sleep" ? { ...sleep, used: invalid } : sleep,
          }),
          ...((part === "both" || part === "bad cache") && {
            cache: part === "bad cache" ? { ...cache, below: invalid } : cache,
          }),
        });
        if (part.startsWith("bad")) {
          expect(next).toBeUndefined();
        } else {
          if (next === undefined) {
            throw new Error("Rejected complete settings");
          }
          control.setCostSettings(next);
          if (part !== "alerts") {
            expected.sleep = sleep;
          }
          if (part !== "sleep") {
            expected.alerts = alerts;
          }
          if (part === "both") {
            expected.cache = cache;
          }
        }
        expect(control.costSettings()).toEqual(expected);
        expect(longestSleep(expected.sleep)).toBe(Math.max(...Object.values(expected.sleep)));
      }
      expect(new Control(state, env).costSettings()).toEqual(expected);
    }),
  );
});

it("keeps dollar amounts, distinguishes a removed price from free and rejects everything else", async () => {
  await fc.assert(
    fc.property(
      fc.oneof(fc.jsonValue(), fc.double(), fc.constantFrom(null, 0, Infinity, Number.NaN)),
      (value) => {
        const accepted =
          value === null || (typeof value === "number" && value >= 0 && value < Infinity);
        expect(parsePrice(value)).toBe(accepted ? value : undefined);
      },
    ),
  );
});
