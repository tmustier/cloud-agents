import type { SandboxUsage } from "./sandbox-usage";

// agent-default (not a user rule): 2026-12-30 — keep four CPUs; a 4 GiB step leaves room for observed 3 GiB spikes.
const shapes = {
  9: { 2: "compact", 3: "small-9", 4: "medium-9", 6: "big-9" },
  10: { 2: "compact-10", 3: "small", 4: "medium-10", 6: "big-10" },
  12: { 2: "compact-12", 3: "small-12", 4: "medium", 6: "big" },
  14: { 2: "compact-14", 3: "small-14", 4: "medium-14", 6: "big-14" },
} as const;
type Disk = keyof typeof shapes;
type Memory = keyof (typeof shapes)[Disk];
export type Size = (typeof shapes)[Disk][Memory];
export type Cause = "memory" | "disk" | "oom";

const resources = new Map<string, { memory: Memory; disk: Disk }>();
for (const disk of [9, 10, 12, 14] as const) {
  for (const memory of [2, 3, 4, 6] as const) {
    resources.set(shapes[disk][memory], { memory, disk });
  }
}

export function adaptive(instance: string): instance is Size {
  return resources.has(instance);
}

function dimensions(size: Size) {
  const shape = resources.get(size);
  if (!shape) {
    throw new Error(`Unknown sandbox size ${size}`);
  }
  return shape;
}

export function memoryTier(memoryMib: number): Size {
  for (const memory of [6, 4, 3, 2] as const) {
    if (memoryMib >= memory * 1024) {
      return shapes[9][memory];
    }
  }
  return "compact";
}

export function allocation(size: Size) {
  const { memory, disk } = dimensions(size);
  return { vcpu: 4, memoryMib: memory * 1024, diskMb: disk * 1000 };
}

// Cloudflare can keep a busy caller or receiver on the previous Worker for an hour.
export function legacySize(size: Size) {
  const { memory, disk } = dimensions(size);
  return memory > 3 || disk > 10 ? "big" : memory > 2 || disk > 9 ? "small" : "compact";
}

export function larger(a: Size, b: Size): Size {
  const x = dimensions(a);
  const y = dimensions(b);
  const disk = x.disk > y.disk ? x.disk : y.disk;
  const memory = x.memory > y.memory ? x.memory : y.memory;
  return shapes[disk][memory];
}

// agent-default (not a user rule): 2026-12-30 — reserve at least 15% for missed peaks. Leave two GB of disk for writes between samples.
const NEXT = { 2: 3, 3: 4, 4: 6, 6: 6 } as const;
const DOWN = { 2: 2, 3: 2, 4: 3, 6: 4 } as const;

export function needs(running: Size, usage: SandboxUsage) {
  const current = dimensions(running);
  const peak = usage.peakAnon / 2 ** 30;
  // agent-default (not a user rule): 2026-12-30 — the full offline suite repeatedly rereads hot files at 2 GiB even with one worker.
  const memory = peak > 3.25 ? 6 : peak > 2.5 ? 4 : peak > 1.7 || usage.offline ? 3 : 2;
  const disk = usage.diskUsed > 10e9 ? 14 : usage.diskUsed > 7e9 ? 12 : 9;
  const causes: Array<Cause> = [];
  if (usage.oomKills > 0) {
    causes.push("oom");
  }
  if (memory > current.memory) {
    causes.push("memory");
  }
  if (disk > current.disk) {
    causes.push("disk");
  }
  const size = shapes[disk][usage.oomKills > 0 ? NEXT[current.memory] : memory];
  const target = larger(size, running);
  return { size, causes, moveTo: target === running ? undefined : target };
}

// agent-default (not a user rule): 2026-12-30 — keep disk and peak warnings for a week, but ease RAM by one step
// after three quieter runs of this agent or 24 of the same role. Bursty projects had 16 light runs between builds.
export const OUTGROWN_FOR_MS = 7 * 24 * 60 * 60 * 1000;
const RECENT = { own: 3, child: 24, root: 24 };
type Cohort = { repo: string; child: boolean };
export type SizeSample = { run: string; size: Size; measured: boolean; oom?: boolean };
export type PreferredSize = {
  own: Size;
  measured?: boolean;
  project?: Size;
  repeatedOom?: boolean;
  oomFloor?: Memory;
};

export function preferredSize({
  own,
  measured,
  project,
  repeatedOom,
  oomFloor,
}: PreferredSize): Size {
  if (!project) {
    return own;
  }
  // Older Control versions report repeated misses without a size.
  const minimum = oomFloor ?? (repeatedOom ? 3 : 2);
  const floor = shapes[dimensions(project).disk][minimum];
  return larger(own, measured ? floor : larger(project, floor));
}

// agent-default (not a user rule): 2026-12-30 — two distinct misses in three days set a floor until a day after the last miss.
const MISSES = 2;
const FLOOR_LIFETIME = 24 * 60 * 60 * 1000;
const MISS_WINDOW = 3 * FLOOR_LIFETIME;
type Reading = { run: string; at: number; memory: Memory };
type History = {
  misses?: Array<{ run: string; at: number; next?: Memory }>;
  memory: Partial<Record<Memory, number>>;
  disk: Partial<Record<Disk, number>>;
  recent: Partial<Record<keyof typeof RECENT, Array<Reading>>>;
};
type Store = { get<T>(key: string): T | undefined; put(key: string, value: History): void };

function keys(cohort?: Cohort) {
  const suffix = cohort ? `:${cohort.repo}` : "";
  const role = !cohort ? "own" : cohort.child ? "child" : "root";
  return { key: `sandboxNeeds${suffix}`, suffix, role } as const;
}

export function rememberedSize(kv: Pick<Store, "get">, cohort?: Cohort) {
  const { key, role, suffix } = keys(cohort);
  const history = kv.get<History>(key);
  const cutoff = Date.now() - OUTGROWN_FOR_MS;
  const live = (at?: number) => at !== undefined && at > cutoff;
  const legacyBig = live(kv.get<number>(`bigSandbox${suffix}`));
  const legacySmall = live(kv.get<number>(`smallSandbox${suffix}`));
  const memory =
    legacyBig || live(history?.memory[6])
      ? 6
      : live(history?.memory[4])
        ? 4
        : legacySmall || live(history?.memory[3])
          ? 3
          : 2;
  const recent = history?.recent[role] ?? [];
  const ease =
    (!cohort || memory === 6) &&
    recent.length === RECENT[role] &&
    recent.every((sample) => live(sample.at) && sample.memory < memory);
  // agent-default (not a user rule): 2026-12-30 — keep projects' existing 12 GB of disk; peak usage reached 11.8 GB even before packing.
  const disk = live(history?.disk[14])
    ? 14
    : cohort || legacyBig || live(history?.disk[12])
      ? 12
      : legacySmall || live(history?.disk[10])
        ? 10
        : 9;
  const misses = history?.misses ?? [];
  const repeatedOom =
    misses.length >= MISSES &&
    misses.every(({ at }) => at > Date.now() - MISS_WINDOW) &&
    misses.some(({ at }) => at > Date.now() - FLOOR_LIFETIME);
  const oomFloor = repeatedOom
    ? misses.reduce<Memory>((floor, { next = 3 }) => (next > floor ? next : floor), 2)
    : undefined;
  return {
    size: shapes[disk][ease ? DOWN[memory] : memory],
    measured: recent.some((sample) => live(sample.at)),
    repeatedOom,
    oomFloor,
  };
}

export function rememberSize(
  kv: Store,
  { run, size, measured, oom }: SizeSample,
  cohort?: Cohort,
): void {
  const { key, role } = keys(cohort);
  const { memory, disk } = dimensions(size);
  const history = kv.get<History>(key) ?? { memory: {}, disk: {}, recent: {} };
  const at = Date.now();
  if (cohort && oom && !history.misses?.some((m) => m.run === run)) {
    history.misses = [{ run, at, next: memory }, ...(history.misses ?? [])].slice(0, MISSES);
  }
  if (memory > 2) {
    history.memory[memory] = at;
  }
  if (disk > 9) {
    history.disk[disk] = at;
  }
  if (measured) {
    const recent = history.recent[role] ?? [];
    const previous = recent.find((sample) => sample.run === run);
    const high = previous && previous.memory > memory ? previous.memory : memory;
    history.recent[role] = [
      { run, at, memory: high },
      ...recent.filter((sample) => sample.run !== run),
    ].slice(0, RECENT[role]);
  }
  kv.put(key, history);
}
