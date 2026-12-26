import { describe, expect, it } from "vite-plus/test";
import {
  chatgptAccount,
  isUnderPrefix,
  nextRun,
  parseJobSpec,
  retryTime,
} from "../src/job-spec.ts";

const at = (iso: string) => Date.parse(iso);
const due = (schedule: Parameters<typeof nextRun>[0], after: string) =>
  new Date(nextRun(schedule, at(after))).toISOString();

const token = (claims: Record<string, Record<string, string>>) =>
  `h.${btoa(JSON.stringify(claims))}.s`;

describe("job schedules", () => {
  it("repeats on a fixed grid", () => {
    const everyTwoHours = { everyMinutes: 120, offsetMinutes: 60 };
    expect(due(everyTwoHours, "2026-12-23T02:10:00Z")).toBe("2026-12-23T03:00:00.000Z");
    expect(due(everyTwoHours, "2026-12-23T03:00:00Z")).toBe("2026-12-23T05:00:00.000Z");
  });

  it("accepts only an unambiguous retry time from this run, including a reset passed during checkpointing", () => {
    const started = at("2026-12-24T01:40:00Z");
    const reset = at("2026-12-24T03:02:30Z");
    expect(retryTime(`${reset}\n`, started)).toBe(reset);
    expect(retryTime(String(started + 1), started)).toBe(started + 1);
    for (const invalid of [
      "",
      "tomorrow",
      "1e14",
      "999999999999999",
      `${reset}.5`,
      `${reset}\n0`,
      String(started),
      String(reset / 1000),
    ]) {
      expect(retryTime(invalid, started)).toBeUndefined();
    }
  });

  it("follows the local clock through daylight saving", () => {
    const daily = { at: "07:00", timeZone: "Europe/London" };
    expect(due(daily, "2026-12-23T06:59:00Z")).toBe("2026-12-23T07:00:00.000Z");
    expect(due(daily, "2026-12-23T07:00:00Z")).toBe("2026-12-24T07:00:00.000Z");
    expect(due(daily, "2027-03-27T12:00:00Z")).toBe("2027-03-28T06:00:00.000Z");
    expect(due(daily, "2027-10-30T12:00:00Z")).toBe("2027-10-31T07:00:00.000Z");
  });

  it("runs weekly on the local weekday", () => {
    const sunday = { at: "19:00", timeZone: "Europe/London", weekday: 0 };
    expect(due(sunday, "2026-12-23T00:00:00Z")).toBe("2026-12-27T19:00:00.000Z");
    expect(due(sunday, "2026-12-27T19:00:00Z")).toBe("2027-01-03T19:00:00.000Z");
  });
});

describe("job settings", () => {
  const good = {
    command: "true",
    schedule: { everyMinutes: 60 },
    size: { vcpu: 1, memoryMib: 2048, diskMb: 4000 },
    maxMinutes: 10,
    maxHoursPerMonth: 20,
    allowedDomains: ["github.com"],
  };

  it("is off unless enabled, and needs its limits", () => {
    expect(parseJobSpec("a", good).enabled).toBe(false);
    expect(parseJobSpec("a", { ...good, enabled: true }).enabled).toBe(true);
    expect(() => parseJobSpec("a", { ...good, maxMinutes: null })).toThrow("maxMinutes");
    expect(() => parseJobSpec("a", { ...good, maxHoursPerMonth: 0 })).toThrow("maxHoursPerMonth");
    expect(() => parseJobSpec("a", { ...good, allowedDomains: null })).toThrow("allowedDomains");
    expect(() => parseJobSpec("A b", good)).toThrow("name");
    expect(() =>
      parseJobSpec("a", { ...good, schedule: { at: "07:00", timeZone: "Mars/Base" } }),
    ).toThrow();
  });

  it("reads the account from a ChatGPT token", () => {
    expect(
      chatgptAccount(token({ "https://api.openai.com/auth": { chatgpt_account_id: "acct" } })),
    ).toBe("acct");
    expect(chatgptAccount(token({}))).toBeUndefined();
    expect(chatgptAccount("not a token")).toBeUndefined();
  });

  it("keeps a credential to its own path", () => {
    expect(isUnderPrefix("/me/repo.git/info/refs", "/me/repo.git/")).toBe(true);
    expect(isUnderPrefix("/me/other.git/info/refs", "/me/repo.git/")).toBe(false);
    expect(isUnderPrefix("/bucket", "/bucket/")).toBe(true);
    expect(isUnderPrefix("/bucket-2/key", "/bucket/")).toBe(false);
    expect(isUnderPrefix("/bucket/../other/key", "/bucket/")).toBe(false);
    expect(isUnderPrefix("/bucket/%2e%2e/other/key", "/bucket/")).toBe(false);
    expect(isUnderPrefix("/bucket/..%2fother/key", "/bucket/")).toBe(false);
    expect(isUnderPrefix("/bucket/%252e%252e%252fother/key", "/bucket/")).toBe(false);
    for (const path of ["/100%25.txt", "/a%2fb", "/%2e%2e/a"]) {
      expect(isUnderPrefix(path, "/")).toBe(true);
    }
    expect(isUnderPrefix("/bucket/caf%C3%A9%20menu.v1.txt", "/bucket/")).toBe(true);
  });
});
