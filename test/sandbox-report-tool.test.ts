import { expect, it } from "vite-plus/test";
import { reportWindow } from "../src/sandbox-report-tool.ts";

const now = Date.parse("2026-12-30T12:04:12Z");
it("reads inclusive start, exclusive cutoff and the owner's report scope", () => {
  const from = Date.parse("2026-12-30T11:00:00Z");
  expect(reportWindow({ from: "2026-12-30T12:00:00+01:00" }, now)).toEqual({
    from,
    to: now - 12_000,
    scope: "all",
  });
  expect(reportWindow({ from, to: now, scope: "trial" }, now)).toEqual({
    from,
    to: now,
    scope: "trial",
  });
});
it("rejects unzoned strings, unsafe boundaries, and unknown report scopes", () => {
  for (const value of [
    null,
    {},
    { from: "2026-12-30T11:00:00" },
    { from: 0 },
    { from: now },
    { from: now - 1, to: now + 1 },
    { from: 1, to: 1 },
    { from: 1, scope: "any" },
    { from: true },
    { from: 0.3 },
  ]) {
    expect(reportWindow(value, now)).toBeUndefined();
  }
});

it("includes per-agent costs only with an explicit boolean", () => {
  expect(reportWindow({ from: 1, agentCosts: true }, now)?.agentCosts).toBe(true);
  expect(reportWindow({ from: 1, agentCosts: "true" }, now)).toBeUndefined();
});
