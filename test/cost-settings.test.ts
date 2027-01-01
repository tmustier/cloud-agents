import type { JsonObject } from "@earendil-works/pi-durable";
import { expect, it } from "vitest";
import {
  longestSleep,
  parseCostSettings,
  sleepText,
  USUAL_ALERTS,
  USUAL_SLEEP,
} from "../src/cost-settings";

it("takes each part of the cost settings whole, or none", () => {
  const sleep = { quiet: 2, programs: 10, used: 3000 };
  expect(parseCostSettings({ sleep })).toEqual({ sleep });
  expect(parseCostSettings({ alerts: { ...USUAL_ALERTS, extra: 1 }, sleep })).toEqual({
    alerts: USUAL_ALERTS,
    sleep,
  });
  const cache = { then: "fix", below: 92.5, least: 20 };
  expect(parseCostSettings({ cache })).toEqual({ cache });
  const refused: Array<JsonObject> = [
    {},
    { sleep: { ...sleep, quiet: 0 } },
    { sleep: { ...sleep, used: 1e13 } },
    { sleep: { ...sleep, programs: 1.5 } },
    { sleep: { quiet: 2 } },
    { alerts: { ...USUAL_ALERTS, then: "email" } },
    { alerts: { ...USUAL_ALERTS, times: 0.5 } },
    { alerts: { ...USUAL_ALERTS, day: "10" } },
    { alerts: null, sleep },
    { warm: { isOn: "yes" } },
    { cache: { then: "report", day: 300 } },
    { cache: { then: "report", below: 101, least: 1 }, sleep },
    { cache: { then: "report", below: 94, least: -1 } },
  ];
  for (const wrong of refused) {
    expect(parseCostSettings(wrong), JSON.stringify(wrong)).toBeUndefined();
  }
});

it("tells an agent when its sandbox stops", () => {
  expect(sleepText(USUAL_SLEEP)).toBe(
    "60 seconds after your last command, or 5 minutes when a program you started, such as Chrome or a server, still runs but waits",
  );
  expect(sleepText({ quiet: 10, programs: 5, used: 5 })).toBe(
    "10 minutes after your last command, also when a program you started, such as Chrome or a server, still runs but waits",
  );
  expect(longestSleep({ quiet: 10, programs: 5, used: 5 })).toBe(10);
});
