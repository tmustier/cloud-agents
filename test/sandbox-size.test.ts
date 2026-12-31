import { nodeState } from "./node-worker";
import { afterEach, expect, it, vi } from "vite-plus/test";
import {
  allocation,
  earlierSizes,
  E2B,
  larger,
  legacySize,
  needs,
  OUTGROWN_FOR_MS,
  preferredSize,
  rememberedSize,
  rememberSize,
  SAILBOX,
  within,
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
  expect(disk).toEqual({
    size: "compact-14",
    shared: "compact-14",
    moveTo: "compact-14",
    causes: ["disk"],
  });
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
    ["big", "large"],
    ["large", "huge"],
    ["huge", "huge"],
  ] as const) {
    expect(needs(running, { ...sample, oomKills: 2, diskUsed: 10e9 + 1 })).toEqual({
      size: target,
      shared: target,
      moveTo: target === running ? undefined : target,
      causes: allocation(running).diskMb < 14_000 ? ["oom", "disk"] : ["oom"],
    });
  }
});

it("keeps a safety margin at each threshold and reports only pressures that need a move", () => {
  const gib = 2 ** 30;
  expect(needs("compact", { ...sample, peakAnon: 1.7 * gib, diskUsed: 7e9 })).toEqual({
    size: "compact",
    shared: "compact",
    causes: [],
  });
  expect(needs("compact", { ...sample, peakAnon: 1.7 * gib + 1, diskUsed: 7e9 + 1 })).toEqual({
    size: "small-12",
    shared: "small-12",
    moveTo: "small-12",
    causes: ["memory", "disk"],
  });
  expect(needs("big", { ...sample, peakAnon: 2.5 * gib + 1 })).toEqual({
    size: "medium-9",
    shared: "medium-9",
    causes: [],
  });
  expect(needs("medium", { ...sample, peakAnon: 3.25 * gib + 1 })).toEqual({
    size: "big-9",
    shared: "big-9",
    moveTo: "big",
    causes: ["memory"],
  });
  expect(needs("big", { ...sample, peakAnon: 4.75 * gib })).toMatchObject({ size: "big-9" });
  expect(needs("big", { ...sample, peakAnon: 4.75 * gib + 1 })).toMatchObject({ moveTo: "large" });
  expect(needs("large", { ...sample, peakAnon: 6.5 * gib + 1 })).toMatchObject({ moveTo: "huge" });
  expect(needs("compact", { ...sample, diskUsed: 17e9 + 1 }).moveTo).toBe("compact-30");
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

it.each([
  ["compact", "small-12"],
  ["small", "medium"],
  ["medium", "big"],
] as const)(
  "raises the measured project floor one tier after two misses on %s",
  (running, raised) => {
    vi.useFakeTimers();
    const kv = storage();
    const size = needs(running, { ...sample, oomKills: 1 }).size;
    const miss = (run: string) => rememberSize(kv, { ...reading(run, size), oom: true }, child);
    const next = (own: Size = "compact", measured = true) => {
      const { size: project, repeatedOom, oomFloor } = rememberedSize(kv, root);
      return preferredSize({ own, measured, project, repeatedOom, oomFloor });
    };
    rememberSize(kv, reading("project peak", "big"), child);
    miss("first");
    miss("first");
    expect(next()).toBe("compact-12");
    const day = 24 * 60 * 60 * 1000;
    vi.setSystemTime(Date.now() + day);
    miss("second");
    expect(next()).toBe(raised);
    expect(next("big-14")).toBe("big-14");
    expect(next("compact", false)).toBe("big");
    expect(rememberedSize(kv, { ...child, repo: "other" }).repeatedOom).toBe(false);
    vi.setSystemTime(Date.now() + day - 1);
    miss("second");
    expect(next()).toBe(raised);
    vi.setSystemTime(Date.now() + 1);
    expect(next()).toBe("compact-12");
  },
);

it("uses the first promotion for existing untyped project misses, including during rollout", () => {
  const kv = storage();
  const at = Date.now();
  kv.put("sandboxNeeds:me/project", {
    memory: { 6: at },
    disk: {},
    recent: {},
    misses: [
      { run: "one", at },
      { run: "two", at },
    ],
  });
  const { size: project, repeatedOom, oomFloor } = rememberedSize(kv, root);
  expect(oomFloor).toBe(3);
  expect(preferredSize({ own: "compact", measured: true, project, repeatedOom })).toBe("small-12");
});

it("gives real builds 4 CPUs with 8 GiB and 8 with 16, and each provider only what it has", () => {
  expect(allocation("large")).toEqual({ vcpu: 4, memoryMib: 8192, diskMb: 20_000 });
  expect(allocation("huge")).toEqual({ vcpu: 8, memoryMib: 16_384, diskMb: 30_000 });
  expect(allocation("compact", SAILBOX).vcpu).toBe(2);
  expect(allocation("large", SAILBOX).vcpu).toBe(4);
  expect(within("huge", SAILBOX)).toBe("huge");
  expect(within("huge", E2B)).toBe("big-30");
  expect(needs("big", { ...sample, oomKills: 1 }, E2B).moveTo).toBeUndefined();
});

const cpu = (cpuFullSeconds: number, cpuHalfSeconds = cpuFullSeconds) => ({
  ...sample,
  cpuFullSeconds,
  cpuHalfSeconds,
});

it("takes the next step with more CPUs after long builds, and keeps it while they are used", () => {
  expect(needs("compact", cpu(599))).toMatchObject({ size: "compact", causes: [] });
  expect(needs("compact", cpu(600))).toEqual({
    size: "huge",
    shared: "compact",
    moveTo: "huge",
    causes: ["cpu"],
  });
  expect(needs("huge", cpu(600))).toMatchObject({ size: "huge", causes: [] });
  expect(needs("huge", cpu(0, 300)).size).toBe("huge");
  expect(needs("huge", cpu(0, 299)).size).toBe("compact");
  expect(needs("compact", cpu(120), SAILBOX).moveTo).toBe("large");
  expect(needs("large", cpu(120), SAILBOX).moveTo).toBe("huge");
  expect(needs("compact", cpu(6000), E2B).moveTo).toBeUndefined();
});

it("keeps what one agent built with to that agent, and large sizes for a day", () => {
  vi.useFakeTimers();
  const kv = storage();
  const build = { ...reading("build", "huge"), shared: "compact" } as const;
  rememberSize(kv, build);
  rememberSize(kv, build, child);
  expect(rememberedSize(kv).size).toBe("huge");
  expect(rememberedSize(kv, child).size).toBe("compact-12");
  rememberSize(kv, { ...reading("peak", "huge"), oom: true }, child);
  rememberSize(kv, { ...reading("again", "huge"), oom: true }, child);
  expect(rememberedSize(kv, child)).toMatchObject({ size: "big-30", oomFloor: 8 });
  expect(earlierSizes("large", 8)).toEqual({ project: "big-14", oomFloor: 6 });
  vi.setSystemTime(Date.now() + 24 * 60 * 60 * 1000);
  expect(rememberedSize(kv).size).toBe("compact-30");
});

it("starts the size that was picked, whatever was measured, with the disk that is needed", () => {
  const measured = { own: "big-14", measured: true, project: "big", oomFloor: 8 } as const;
  expect(preferredSize(measured)).toBe("large");
  expect(preferredSize({ ...measured, chosen: "2gb" })).toBe("compact-20");
  expect(preferredSize({ own: "compact", chosen: "16gb" })).toBe("huge");
});
