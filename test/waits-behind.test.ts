import { expect, it } from "vite-plus/test";
import { kindsOf } from "../web/waits-behind.ts";

it("counts what waits behind a decision by its kind", () => {
  expect(
    kindsOf([
      { kind: "report" },
      { kind: "report" },
      { kind: "event", from: "Schedule" },
      { kind: "event", from: "GitHub" },
      { kind: "message" },
    ]),
  ).toBe("2 results, 1 schedule, 2 messages");
  expect(kindsOf([{ kind: "report" }])).toBe("1 result");
  expect(
    kindsOf([
      { kind: "event", from: "Schedule" },
      { kind: "event", from: "Schedule" },
    ]),
  ).toBe("2 schedules");
});
