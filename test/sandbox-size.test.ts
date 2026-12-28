import { afterEach, expect, it, vi } from "vite-plus/test";
import { larger, needs, OUTGROWN_FOR_MS, rememberedSize, rememberSize } from "../src/sandbox-size";

const sample = { peakAnon: 0, anon: 0, file: 0, diskUsed: 0, oomKills: 0 };

afterEach(() => {
  vi.useRealTimers();
});

it("keeps earlier big marks and expires the two sizes independently for each agent and repository", () => {
  vi.useFakeTimers();
  const now = Date.now();
  const kept = new Map<string, number>([
    ["bigSandbox", now],
    ["bigSandbox:repo", now],
  ]);
  const kv = {
    get: (k: string) => kept.get(k),
    put: (k: string, value: number) => void kept.set(k, value),
  };
  vi.setSystemTime(now + 1000);
  rememberSize(kv, "small", "repo");
  expect(rememberedSize(kv)).toBe("big");
  expect(rememberedSize(kv, "repo")).toBe("big");
  expect(rememberedSize(kv, "another")).toBe("compact");
  vi.setSystemTime(now + OUTGROWN_FOR_MS);
  expect(rememberedSize(kv)).toBe("compact");
  expect(rememberedSize(kv, "repo")).toBe("small");
  rememberSize(kv, "big");
  expect(larger(rememberedSize(kv), rememberedSize(kv, "repo"))).toBe("big");
  expect(larger("small", "big")).toBe("big");
  vi.setSystemTime(now + OUTGROWN_FOR_MS + 1000);
  expect(rememberedSize(kv, "repo")).toBe("compact");
});

it("tracks the thresholds exceeded, even on a larger machine, without promoting twice for one OOM", () => {
  const gib = 2 ** 30;
  expect(needs("compact", { ...sample, peakAnon: 1.7 * gib, diskUsed: 7e9 })).toBeUndefined();
  expect(needs("compact", { ...sample, peakAnon: 1.7 * gib + 1, diskUsed: 7e9 + 1 })).toEqual({
    size: "small",
    causes: ["memory", "disk"],
  });
  expect(needs("compact", { ...sample, oomKills: 2 })).toEqual({ size: "small", causes: ["oom"] });
  expect(needs("compact", { ...sample, diskUsed: 8e9 + 1 })).toEqual({
    size: "big",
    causes: ["disk"],
  });
  expect(needs("small", { ...sample, peakAnon: 2.5 * gib, diskUsed: 8e9 })?.size).toBe("small");
  expect(needs("small", { ...sample, peakAnon: 2.5 * gib + 1 })?.size).toBe("big");
  expect(needs("big", { ...sample, peakAnon: 2 * gib })?.size).toBe("small");
  expect(needs("big", { ...sample, oomKills: 1 })?.size).toBe("big");
});
