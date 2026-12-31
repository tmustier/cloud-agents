import type { SandboxUsage } from "./sandbox-usage";

const NAMES = { 2: "compact", 3: "small", 4: "medium", 6: "big", 8: "large", 16: "huge" } as const;
const DISKS = [9, 10, 12, 14, 20, 30] as const;
export type Memory = keyof typeof NAMES;
type Disk = (typeof DISKS)[number];
type Name = (typeof NAMES)[Memory];
export type Size = Name | `${Name}-${Disk}`;
export type Cause = "memory" | "disk" | "oom" | "cpu";
const MEMORIES = [2, 3, 4, 6, 8, 16] as const;
/** The disk of a size whose name has none. */
const PLAIN: Record<Memory, Disk> = { 2: 9, 3: 10, 4: 12, 6: 12, 8: 20, 16: 30 };
// agent-default (not a user rule): 2026-12-31 — sizes for real builds have room for a Rust project's target folder.
const LEAST_DISK: Record<Memory, Disk> = { 2: 9, 3: 9, 4: 9, 6: 9, 8: 20, 16: 30 };

/** The CPUs a provider's machines have at each size, and its largest size. */
export type Ladder = {
  cpus: Record<Memory, number>;
  largest: Memory;
  /** How long commands may keep every CPU busy in one run before the next one gets more. */
  fullCpuSeconds: number;
};
// agent-default (not a user rule): 2026-12-30 — small sizes keep four CPUs, as Cloudflare bills CPU by use.
// agent-default (not a user rule): 2026-12-31 — ten minutes: 16 GiB costs 9 cents an hour more than 6, also while idle.
// Its 8 CPUs built Rust in half the time on some of Cloudflare's processors and no faster on others.
export const CLOUDFLARE: Ladder = {
  cpus: { 2: 4, 3: 4, 4: 4, 6: 4, 8: 4, 16: 8 },
  largest: 16,
  fullCpuSeconds: 600,
};
// agent-default (not a user rule): 2026-12-31 — Sail bills what is used, so more CPUs only count towards the
// organisation's limit of CPUs on active machines.
export const SAILBOX: Ladder = {
  cpus: { 2: 2, 3: 2, 4: 2, 6: 2, 8: 4, 16: 8 },
  largest: 16,
  fullCpuSeconds: 120,
};
export const E2B: Ladder = {
  cpus: { 2: 2, 3: 2, 4: 2, 6: 2, 8: 2, 16: 2 },
  largest: 6,
  fullCpuSeconds: Infinity,
};

const most = <T extends number>(a: T, b: T): T => (a > b ? a : b);
const least = <T extends number>(a: T, b: T): T => (a < b ? a : b);

function sizeOf(memory: Memory, disk: Disk): Size {
  const room = most(disk, LEAST_DISK[memory]);
  return room === PLAIN[memory] ? NAMES[memory] : `${NAMES[memory]}-${room}`;
}

const resources = new Map<string, { memory: Memory; disk: Disk }>();
for (const memory of MEMORIES) {
  for (const disk of DISKS) {
    if (disk >= LEAST_DISK[memory]) {
      resources.set(sizeOf(memory, disk), { memory, disk });
    }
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
  return sizeOf(MEMORIES.findLast((memory) => memoryMib >= memory * 1024) ?? 2, 9);
}

export function allocation(size: Size, ladder = CLOUDFLARE) {
  const { memory, disk } = dimensions(size);
  return { vcpu: ladder.cpus[memory], memoryMib: memory * 1024, diskMb: disk * 1000 };
}

/** The nearest size a provider has. */
export function within(size: Size, { largest }: Ladder): Size {
  const { memory, disk } = dimensions(size);
  return memory > largest ? sizeOf(largest, disk) : size;
}

/** A size that an agent, its owner or a project picks, by its memory. */
export const SIZE_CHOICES = ["2gb", "3gb", "4gb", "6gb", "8gb", "16gb"] as const;
export type SizeChoice = (typeof SIZE_CHOICES)[number];
const CHOSEN: Record<SizeChoice, Memory> = {
  "2gb": 2,
  "3gb": 3,
  "4gb": 4,
  "6gb": 6,
  "8gb": 8,
  "16gb": 16,
};

/** What one agent may pick: `auto` follows what it needs, also when its project picked a size. */
export type SandboxSize = SizeChoice | "auto";
export const SANDBOX_SIZES: ReadonlyArray<SandboxSize> = ["auto", ...SIZE_CHOICES];
export const NO_SUCH_SIZE = `Sandbox size: ${SANDBOX_SIZES.join(", ")}.`;

export function isSandboxSize(value: unknown): value is SandboxSize {
  return value === "auto" || isSizeChoice(value);
}

export function isSizeChoice(value: unknown): value is SizeChoice {
  return SIZE_CHOICES.some((choice) => choice === value);
}

// Cloudflare can keep a busy caller or receiver on the previous Worker for an hour.
export function legacySize(size: Size) {
  const { memory, disk } = dimensions(size);
  return memory > 3 || disk > 10 ? "big" : memory > 2 || disk > 9 ? "small" : "compact";
}

/** A hint for an agent on the previous Worker, which knows no size over 6 GiB and 14 GB. */
export function earlierSizes(size: Size, floor: Memory | undefined) {
  const { memory, disk } = dimensions(size);
  return {
    project: sizeOf(least(memory, 6), least(disk, 14)),
    oomFloor: floor && least(floor, 6),
  };
}

export function larger(a: Size, b: Size): Size {
  const x = dimensions(a);
  const y = dimensions(b);
  return sizeOf(most(x.memory, y.memory), most(x.disk, y.disk));
}

// agent-default (not a user rule): 2026-12-30 — reserve at least 15% for missed peaks. Leave two GB of disk for writes between samples.
const NEXT = { 2: 3, 3: 4, 4: 6, 6: 8, 8: 16, 16: 16 } as const;
const DOWN = { 2: 2, 3: 2, 4: 3, 6: 4, 8: 6, 16: 8 } as const;

/** The smallest size with more CPUs, when commands kept all of this one's busy; this one's while they use over half. */
function memoryForCpus(running: Memory, usage: SandboxUsage, { cpus, fullCpuSeconds }: Ladder) {
  const { cpuFullSeconds = 0, cpuHalfSeconds = 0 } = usage;
  if (cpuFullSeconds >= fullCpuSeconds) {
    const more = MEMORIES.find((memory) => cpus[memory] > cpus[running]);
    if (more !== undefined) {
      return more;
    }
  }
  // agent-default (not a user rule): 2026-12-31 — the same work takes about half as long with twice the CPUs.
  return cpuHalfSeconds >= fullCpuSeconds / 2
    ? (MEMORIES.find((memory) => cpus[memory] === cpus[running]) ?? 2)
    : 2;
}

export function needs(running: Size, usage: SandboxUsage, ladder = CLOUDFLARE) {
  const current = dimensions(running);
  const peak = usage.peakAnon / 2 ** 30;
  const held: Memory =
    peak > 6.5
      ? 16
      : peak > 4.75
        ? 8
        : peak > 3.25
          ? 6
          : peak > 2.5
            ? 4
            : // agent-default (not a user rule): 2026-12-30 — the full offline suite repeatedly rereads hot files at 2 GiB even with one worker.
              peak > 1.7 || usage.offline
              ? 3
              : 2;
  const memory = least(usage.oomKills > 0 ? NEXT[current.memory] : held, ladder.largest);
  const cpu = memoryForCpus(current.memory, usage, ladder);
  const disk =
    usage.diskUsed > 17e9
      ? 30
      : usage.diskUsed > 12e9
        ? 20
        : usage.diskUsed > 10e9
          ? 14
          : usage.diskUsed > 7e9
            ? 12
            : 9;
  const causes: Array<Cause> = [];
  if (usage.oomKills > 0) {
    causes.push("oom");
  }
  if (least(held, ladder.largest) > current.memory) {
    causes.push("memory");
  }
  if (disk > current.disk) {
    causes.push("disk");
  }
  if (cpu > current.memory) {
    causes.push("cpu");
  }
  const size = sizeOf(most(memory, cpu), disk);
  const target = larger(size, running);
  return {
    size,
    /** What it says about other agents of the project, which may not build for as long. */
    shared: sizeOf(memory, disk),
    causes,
    moveTo: target === running ? undefined : target,
  };
}

// agent-default (not a user rule): 2026-12-30 — keep disk and peak warnings for a week, but ease RAM by one step
// after three quieter runs of this agent or 24 of the same role. Bursty projects had 16 light runs between builds.
export const OUTGROWN_FOR_MS = 7 * 24 * 60 * 60 * 1000;
// agent-default (not a user rule): 2026-12-31 — sizes over 6 GiB only for a day, as they cost most while idle.
const LARGE_FOR_MS = 24 * 60 * 60 * 1000;
const RECENT = { own: 3, child: 24, root: 24 };
type Cohort = { repo: string; child: boolean };
export type SizeSample = {
  run: string;
  size: Size;
  /** `size` without what CPUs added to it. */
  shared?: Size;
  measured: boolean;
  oom?: boolean;
};
export type PreferredSize = {
  /** What the agent, its owner or its project picked, which wins over what was measured. */
  chosen?: SizeChoice;
  own: Size;
  measured?: boolean;
  project?: Size;
  repeatedOom?: boolean;
  oomFloor?: Memory;
};

export function preferredSize({ chosen, ...measured }: PreferredSize): Size {
  const size = measuredSize(measured);
  return chosen === undefined ? size : sizeOf(CHOSEN[chosen], dimensions(size).disk);
}

function measuredSize({
  own,
  measured,
  project,
  repeatedOom,
  oomFloor,
}: Omit<PreferredSize, "chosen">): Size {
  if (!project) {
    return own;
  }
  // Older Control versions report repeated misses without a size.
  const minimum = oomFloor ?? (repeatedOom ? 3 : 2);
  const floor = sizeOf(minimum, dimensions(project).disk);
  return larger(own, measured ? floor : larger(project, floor));
}

// agent-default (not a user rule): 2026-12-30 — two distinct misses in three days set a floor until a day after the last miss.
const MISSES = 2;
const FLOOR_LIFETIME = 24 * 60 * 60 * 1000;
const MISS_WINDOW = 3 * FLOOR_LIFETIME;
// agent-default (not a user rule): 2026-12-31 — what one agent needed gives the project's others at most 6 GiB, and
// repeated misses at most 8, as they would pay for 16 while idle. The agent itself, or a choice, can go to 16.
const MOST_SHARED = 6;
const MOST_FLOOR = 8;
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

const live = (at?: number, age = OUTGROWN_FOR_MS) => at !== undefined && at > Date.now() - age;

export function rememberedSize(kv: Pick<Store, "get">, cohort?: Cohort) {
  const { key, role, suffix } = keys(cohort);
  const history = kv.get<History>(key);
  const legacyBig = live(kv.get<number>(`bigSandbox${suffix}`));
  const legacySmall = live(kv.get<number>(`smallSandbox${suffix}`));
  const memory = most(
    MEMORIES.findLast((step) =>
      live(history?.memory[step], step > MOST_SHARED ? LARGE_FOR_MS : OUTGROWN_FOR_MS),
    ) ?? 2,
    legacyBig ? 6 : legacySmall ? 3 : 2,
  );
  const recent = history?.recent[role] ?? [];
  const ease =
    (!cohort || memory === MOST_SHARED) &&
    recent.length === RECENT[role] &&
    recent.every((sample) => live(sample.at) && sample.memory < memory);
  // agent-default (not a user rule): 2026-12-30 — keep projects' existing 12 GB of disk; peak usage reached 11.8 GB even before packing.
  const disk = most(
    DISKS.findLast((step) => live(history?.disk[step])) ?? 9,
    cohort || legacyBig ? 12 : legacySmall ? 10 : 9,
  );
  const misses = history?.misses ?? [];
  const repeatedOom =
    misses.length >= MISSES &&
    misses.every(({ at }) => at > Date.now() - MISS_WINDOW) &&
    misses.some(({ at }) => at > Date.now() - FLOOR_LIFETIME);
  const oomFloor = repeatedOom
    ? misses.reduce<Memory>((floor, { next = 3 }) => (next > floor ? next : floor), 2)
    : undefined;
  return {
    size: sizeOf(ease ? DOWN[memory] : memory, disk),
    measured: recent.some((sample) => live(sample.at)),
    repeatedOom,
    oomFloor,
  };
}

export function rememberSize(
  kv: Store,
  { run, size, shared, measured, oom }: SizeSample,
  cohort?: Cohort,
): void {
  const { key, role } = keys(cohort);
  const { memory: needed, disk } = dimensions(cohort ? (shared ?? size) : size);
  const memory = cohort ? least(needed, MOST_SHARED) : needed;
  const history = kv.get<History>(key) ?? { memory: {}, disk: {}, recent: {} };
  const at = Date.now();
  if (cohort && oom && !history.misses?.some((m) => m.run === run)) {
    history.misses = [
      { run, at, next: least(needed, MOST_FLOOR) },
      ...(history.misses ?? []),
    ].slice(0, MISSES);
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
