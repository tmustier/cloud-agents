import { readFileSync } from "node:fs";
import { availableParallelism, freemem, totalmem } from "node:os";
import { join, normalize } from "node:path";

// Linux MemAvailable counts active file pages too. Reclaiming Chrome and workerd's hot pages stalls both.
function workingSet() {
  if (process.platform !== "linux" || !process.constrainedMemory()) {
    return 0;
  }
  try {
    const group = /^0::(.*)$/m.exec(readFileSync("/proc/self/cgroup", "utf8"))?.[1];
    if (!group) {
      return 0;
    }
    const path = join("/sys/fs/cgroup", normalize(group));
    const current = Number(readFileSync(join(path, "memory.current"), "utf8"));
    const stats = readFileSync(join(path, "memory.stat"), "utf8");
    return activeBytes(current, stats);
  } catch (error) {
    if (
      error instanceof Error &&
      "code" in error &&
      (error.code === "ENOENT" || error.code === "EACCES")
    ) {
      return 0;
    }
    throw error;
  }
}

export function activeBytes(current: number, stats: string) {
  const inactive = Number(/^inactive_file (\d+)$/m.exec(stats)?.[1]);
  return Number.isFinite(current - inactive) ? Math.max(0, current - inactive) : 0;
}

export function memoryBudget(limit: number, available: number, used = 0) {
  return Math.min(limit ? Math.max(0, limit - used) : Infinity, available);
}

// agent-default (not a user rule): 2026-12-30 — two Chrome + Worker runs peaked at 2.3 GiB; three unit workers at 2.55 GiB.
const OFFLINE = 1200 * 2 ** 20;
const UNIT = 896 * 2 ** 20;

export function testWorkers(
  suite: "offline" | "unit",
  memory = memoryBudget(process.constrainedMemory(), freemem(), workingSet()),
  cpus = availableParallelism(),
): number {
  const bytes = suite === "offline" ? OFFLINE : UNIT;
  // Vitest reserves one CPU for its coordinator.
  const workers = suite === "offline" ? cpus : cpus - 1;
  return Math.max(1, Math.min(workers, Math.floor(memory / bytes)));
}

export function serializeChecks(
  memory = memoryBudget(process.constrainedMemory(), totalmem()),
  cpus = availableParallelism(),
) {
  return memory < cpus * OFFLINE + Math.max(1, cpus - 1) * UNIT;
}
