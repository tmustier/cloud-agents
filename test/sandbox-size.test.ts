import { nodeState } from "./node-worker";
import { afterEach, expect, it, vi } from "vite-plus/test";
import {
  allocation,
  larger,
  legacySize,
  needs,
  OUTGROWN_FOR_MS,
  preferredSize,
  rememberedSize,
  rememberSize,
} from "../src/sandbox-size";
import type { Size } from "../src/sandbox-size";

const sample = { peakAnon: 0, anon: 0, file: 0, diskUsed: 0, oomKills: 0 };
const child = { repo: "me/project", child: true };
const root = { ...child, child: false };
function storage() {
  return nodeState("agent").storage.kv;
}
const reading = (run: string, size: Size = "compact") => ({ run, size, measured: true });

afterEach(() => {
  vi.useRealTimers();
});

it("keeps legacy warnings until enough measurements or expiry, counting runs, not backups", () => {
  vi.useFakeTimers();
  const now = Date.now();
  const kv = storage();
  kv.put("bigSandbox", now);
  kv.put("bigSandbox:me/project", now);
  vi.setSystemTime(now + 1000);
  for (let i = 0; i < 25; i++) {
    rememberSize(kv, reading("one"));
  }
  rememberSize(kv, reading("two", "small-9"));
  rememberSize(kv, { ...reading("missing"), measured: false });
  expect(rememberedSize(kv).size).toBe("big");
  rememberSize(kv, reading("three"));
  expect(rememberedSize(kv).size).toBe("medium");
  expect(rememberedSize(kv, child).size).toBe("big");
  vi.setSystemTime(now + OUTGROWN_FOR_MS);
  expect(rememberedSize(kv, child).size).toBe("compact-12");
  expect(rememberedSize(kv).size).toBe("small-9");
  vi.setSystemTime(now + OUTGROWN_FOR_MS + 1000);
  expect(rememberedSize(kv).size).toBe("compact");
});

it("preserves a role's high-water mark until 24 quieter runs and shares disk between roles", () => {
  const kv = storage();
  rememberSize(kv, reading("root", "big-14"), root);
  for (let i = 0; i < 23; i++) {
    rememberSize(kv, reading(`child-${i}`), child);
  }
  expect(rememberedSize(kv, child).size).toBe("big-14");
  rememberSize(kv, reading("another"), child);
  expect(rememberedSize(kv, child).size).toBe("medium-14");
  expect(rememberedSize(kv, root).size).toBe("big-14");
  rememberSize(kv, reading("another", "big-9"), child);
  rememberSize(kv, reading("another"), child);
  expect(rememberedSize(kv, child).size).toBe("big-14");
  expect(rememberedSize(kv, { ...child, repo: "me/other" }).size).toBe("compact-12");
});

it("combines memory and disk independently, preserving measured disk without pinning RAM", () => {
  const kv = storage();
  const disk = needs("compact", { ...sample, diskUsed: 10e9 + 1 });
  expect(disk).toEqual({ size: "compact-14", moveTo: "compact-14", causes: ["disk"] });
  rememberSize(kv, reading("disk", disk.size), child);
  expect(rememberedSize(kv, root).size).toBe("compact-14");
  expect(larger("big-9", disk.size)).toBe("big-14");
  expect(larger(disk.size, "medium")).toBe("medium-14");
  expect(allocation("small")).toEqual({ memoryMib: 3072, diskMb: 10_000, vcpu: 4 });
  expect(allocation("medium-14")).toEqual({ memoryMib: 4096, diskMb: 14_000, vcpu: 4 });
});

it("moves up one RAM step per OOM run, even with a simultaneous disk warning", () => {
  for (const [running, target] of [
    ["compact", "small-14"],
    ["small-9", "medium-14"],
    ["medium", "big-14"],
    ["big", "big-14"],
  ] as const) {
    expect(needs(running, { ...sample, oomKills: 2, diskUsed: 10e9 + 1 })).toEqual({
      size: target,
      moveTo: target,
      causes: ["oom", "disk"],
    });
  }
});

it("keeps a safety margin at each threshold and reports only pressures that need a move", () => {
  const gib = 2 ** 30;
  expect(needs("compact", { ...sample, peakAnon: 1.7 * gib, diskUsed: 7e9 })).toEqual({
    size: "compact",
    causes: [],
  });
  expect(needs("compact", { ...sample, peakAnon: 1.7 * gib + 1, diskUsed: 7e9 + 1 })).toEqual({
    size: "small-12",
    moveTo: "small-12",
    causes: ["memory", "disk"],
  });
  expect(needs("big", { ...sample, peakAnon: 2.5 * gib + 1 })).toEqual({
    size: "medium-9",
    causes: [],
  });
  expect(needs("medium", { ...sample, peakAnon: 3.25 * gib + 1 })).toEqual({
    size: "big-9",
    moveTo: "big",
    causes: ["memory"],
  });
});

it("sends a size older Workers understand in both directions during a rollout", () => {
  expect(legacySize("compact")).toBe("compact");
  expect(legacySize("small-9")).toBe("small");
  expect(legacySize("compact-14")).toBe("big");
  expect(legacySize("medium")).toBe("big");
});

it("uses the project for a cold or expired agent but not for a measured compact agent", () => {
  vi.useFakeTimers();
  const kv = storage();
  const next = () => {
    const { size: own, measured } = rememberedSize(kv);
    return preferredSize({ own, measured, project: "big-14" });
  };
  expect(next()).toBe("big-14");
  rememberSize(kv, { ...reading("silent"), measured: false });
  expect(next()).toBe("big-14");
  rememberSize(kv, reading("light"));
  expect(next()).toBe("compact-14");
  rememberSize(kv, reading("heavy", "small-9"));
  expect(next()).toBe("small-14");
  vi.setSystemTime(Date.now() + OUTGROWN_FOR_MS);
  expect(next()).toBe("big-14");
});

it("restores project warnings after distinct OOM runs, not repeated samples of one kill", () => {
  vi.useFakeTimers();
  const kv = storage();
  const miss = (run: string) => rememberSize(kv, { ...reading(run, "small-9"), oom: true }, child);
  const next = () => {
    const { size: project, repeatedOom } = rememberedSize(kv, root);
    return preferredSize({ own: "compact", measured: true, project, repeatedOom });
  };
  rememberSize(kv, reading("project peak", "big"), child);
  miss("first");
  miss("first");
  expect(next()).toBe("compact-12");
  miss("second");
  expect(next()).toBe("big");
  expect(rememberedSize(kv, { ...child, repo: "other" }).repeatedOom).toBe(false);
  vi.setSystemTime(Date.now() + 3 * 24 * 60 * 60 * 1000);
  expect(next()).toBe("compact-12");
});
