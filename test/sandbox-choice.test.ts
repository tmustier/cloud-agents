import { expect, test } from "vitest";
import { sandboxChoice } from "../web/sandbox-choice.ts";

const offline = { provider: "e2b", hasKey: true } as const;
test("automatic follows the owner's sandbox and reacts to a removed key", () => {
  expect(
    sandboxChoice(offline, undefined, undefined, undefined, "anthropic/claude").automatic,
  ).toBe("e2b");
  const noKey = { ...offline, hasKey: false };
  expect(sandboxChoice(noKey, undefined, undefined, undefined, undefined).automatic).toBe(
    "cloudflare",
  );
  expect(sandboxChoice(noKey, "e2b", undefined, undefined, undefined).conflict).toContain("key");
});

test.each([
  ["owner/repo", undefined, undefined],
  [undefined, "work", undefined],
  [undefined, undefined, "antigravity/gemini"],
])(
  "incompatible choices use Cloudflare automatically but flag an explicit E2B override: %s %s %s",
  (repo, profile, model) => {
    expect(sandboxChoice(offline, undefined, repo, profile, model)).toMatchObject({
      automatic: "cloudflare",
      conflict: undefined,
    });
    expect(sandboxChoice(offline, "e2b", repo, profile, model).conflict).toContain("Cloudflare");
    expect(sandboxChoice(offline, "cloudflare", repo, profile, model).conflict).toBeUndefined();
  },
);
