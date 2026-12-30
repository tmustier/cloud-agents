import { availableParallelism, freemem, totalmem } from "node:os";

// libuv reads memory.max for this process's cgroup and MemAvailable on Linux. memory.current includes reclaimable files.
export function memoryBudget(limit = process.constrainedMemory(), available = freemem()) {
  return Math.min(limit || Infinity, available);
}

// agent-default (not a user rule): 2026-12-30 — two Chrome + Worker runs peaked at 2.3 GiB; three unit workers at 2.55 GiB.
const OFFLINE = 1200 * 2 ** 20;
const UNIT = 896 * 2 ** 20;

export function testWorkers(
  suite: "offline" | "unit",
  memory = memoryBudget(),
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
