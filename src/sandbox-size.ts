import type { SandboxUsage } from "./sandbox-usage";

// agent-default (not a user rule): 2026-12-28 — 4 vCPUs halved install and test times vs 2; 8 did no better. Disk peaked
// at 7.56 GB outside repositories, so leave space to pack the workspace even on the 2 GiB trial machines.
export const SIZES = {
  compact: { vcpu: 4, memoryMib: 2048, diskMb: 9000 },
  small: { vcpu: 4, memoryMib: 3072, diskMb: 10_000 },
  big: { vcpu: 4, memoryMib: 6144, diskMb: 12_000 },
};
export type Size = keyof typeof SIZES;
export type Upgrade = Exclude<Size, "compact">;
export type Cause = "memory" | "disk" | "oom";

export function larger(a: Size, b: Size): Size {
  return SIZES[a].memoryMib > SIZES[b].memoryMib ? a : b;
}

// agent-default (not a user rule): 2026-12-28 — 1.7 GiB clears the observed median (1.5) with 15% in reserve, like
// the 2.5 GiB threshold above the 90th percentile (2.4). Leave 2 GB for growth and packing a backup on each disk.
const LIMITS = {
  compact: { memory: 1.7 * 2 ** 30, disk: 7e9 },
  small: { memory: 2.5 * 2 ** 30, disk: 8e9 },
};

/** The smallest machine that fits the sample, even if it ran on a larger one. */
export function needs(
  running: Size,
  usage: SandboxUsage,
): { size: Upgrade; causes: Array<Cause> } | undefined {
  for (const [from, size] of [
    ["small", "big"],
    ["compact", "small"],
  ] as const) {
    const causes: Array<Cause> = [];
    if (usage.oomKills > 0 && larger(running, from) === running) {
      causes.push("oom");
    }
    if (usage.peakAnon > LIMITS[from].memory) {
      causes.push("memory");
    }
    if (usage.diskUsed > LIMITS[from].disk) {
      causes.push("disk");
    }
    if (causes.length > 0) {
      return { size, causes };
    }
  }
  return undefined;
}

// agent-default (not a user rule): 2026-12-28 — keep the existing week of history, independently for each size.
export const OUTGROWN_FOR_MS = 7 * 24 * 60 * 60 * 1000;

function key(size: Upgrade, repo?: string): string {
  return `${size}Sandbox${repo === undefined ? "" : `:${repo}`}`;
}

export function rememberedSize(kv: { get(key: string): number | undefined }, repo?: string): Size {
  for (const size of ["big", "small"] as const) {
    const at = kv.get(key(size, repo));
    if (typeof at === "number" && Date.now() - at < OUTGROWN_FOR_MS) {
      return size;
    }
  }
  return "compact";
}

export function rememberSize(
  kv: { put(key: string, value: number): void },
  size: Upgrade,
  repo?: string,
): void {
  kv.put(key(size, repo), Date.now());
}
