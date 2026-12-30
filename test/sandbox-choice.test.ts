import { expect, test } from "vitest";
import { sandboxChoice } from "../web/sandbox-choice.ts";

const configured = { provider: "e2b", hasKey: true } as const;
test("automatic follows the owner's sandbox and reacts to a removed key", () => {
  expect(sandboxChoice(configured, undefined, undefined, "anthropic/claude").automatic).toBe("e2b");
  const noKey = { ...configured, hasKey: false };
  expect(sandboxChoice(noKey, undefined, undefined, undefined).automatic).toBe("cloudflare");
  expect(sandboxChoice(noKey, "e2b", undefined, undefined).conflict).toContain("key");
});

test("an explicit E2B choice overrides a Cloudflare default", () => {
  expect(
    sandboxChoice({ provider: "cloudflare", hasKey: true }, "e2b", undefined, "anthropic/claude"),
  ).toEqual({
    automatic: "cloudflare",
    unavailable: { e2b: undefined, sailbox: expect.stringContaining("Sailbox") },
    conflict: undefined,
  });
});

test.each([
  ["work", undefined],
  [undefined, "antigravity/gemini"],
])(
  "incompatible choices use Cloudflare automatically but flag an explicit E2B override: %s %s",
  (profile, model) => {
    expect(sandboxChoice(configured, undefined, profile, model)).toMatchObject({
      automatic: "cloudflare",
      conflict: undefined,
    });
    expect(sandboxChoice(configured, "e2b", profile, model).conflict).toContain("Cloudflare");
    expect(sandboxChoice(configured, "cloudflare", profile, model).conflict).toBeUndefined();
  },
);

const sailbox = { provider: "sailbox", hasKey: false, hasSailboxKey: true } as const;

test("Sailbox and E2B keys are independent, including older settings", () => {
  expect(sandboxChoice(sailbox, "sailbox", undefined, undefined)).toMatchObject({
    automatic: "sailbox",
    conflict: undefined,
  });
  expect(sandboxChoice(sailbox, "e2b", undefined, undefined).conflict).toContain("E2B");
  expect(sandboxChoice(configured, "sailbox", undefined, undefined).conflict).toContain("Sailbox");
  const removed = { ...sailbox, hasKey: true, hasSailboxKey: false };
  expect(sandboxChoice(removed, "e2b", undefined, undefined)).toMatchObject({
    automatic: "cloudflare",
    conflict: undefined,
  });
  expect(sandboxChoice(removed, "sailbox", undefined, undefined).conflict).toContain("Sailbox");
});

test.each([
  ["work", undefined],
  [undefined, "antigravity/gemini"],
])("Sailbox falls back unless explicitly picked: %s %s", (profile, model) => {
  expect(sandboxChoice(sailbox, undefined, profile, model)).toMatchObject({
    automatic: "cloudflare",
    conflict: undefined,
  });
  expect(sandboxChoice(sailbox, "sailbox", profile, model).conflict).toContain("Cloudflare");
});

test("the trial describes server assignment only with both keys, before expiry and for eligible setups", () => {
  const trial = { ...configured, hasSailboxKey: true, trialUntil: 100 };
  expect(sandboxChoice(trial, undefined, undefined, undefined, false, 99).automatic).toBe("random");
  for (const choice of ["cloudflare", "e2b", "sailbox", "runner:mac"] as const) {
    expect(sandboxChoice(trial, choice, undefined, undefined, false, 99)).toMatchObject({
      automatic: "random",
      conflict: undefined,
    });
  }
  expect(sandboxChoice(trial, undefined, undefined, undefined, false, 100).automatic).toBe("e2b");
  expect(
    sandboxChoice({ ...trial, hasSailboxKey: false }, undefined, undefined, undefined, false, 99)
      .automatic,
  ).toBe("cloudflare");
  expect(
    sandboxChoice({ ...trial, hasKey: false }, undefined, undefined, undefined, false, 99)
      .automatic,
  ).toBe("cloudflare");
  expect(sandboxChoice(trial, undefined, "work", undefined, false, 99).automatic).toBe(
    "cloudflare",
  );
  expect(sandboxChoice(trial, undefined, undefined, "antigravity/pro", false, 99).automatic).toBe(
    "cloudflare",
  );
});
