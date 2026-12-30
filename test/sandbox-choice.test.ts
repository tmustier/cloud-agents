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
  ).toEqual({ automatic: "cloudflare", unavailable: undefined, conflict: undefined });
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
