import { availableParallelism, freemem, totalmem } from "node:os";

// libuv reads memory.max for this process's cgroup and MemAvailable on Linux. memory.current includes reclaimable files.
export function memoryBudget(limit = process.constrainedMemory(), available = freemem()) {
  return Math.min(limit || Infinity, available);
}

export function testWorkers(
  suite: "offline" | "unit",
  memory = memoryBudget(),
  cpus = availableParallelism(),
): number {
  // agent-default (not a user rule): 2026-12-30 — two Chrome + Worker runs peaked at 2.3 GiB; three unit workers at 2.55 GiB.
  const bytes = (suite === "offline" ? 1200 : 896) * 2 ** 20;
  // Vitest reserves one CPU for its coordinator.
  const workers = suite === "offline" ? cpus : cpus - 1;
  return Math.max(1, Math.min(workers, Math.floor(memory / bytes)));
}

export function serializeChecks(memory = memoryBudget(process.constrainedMemory(), totalmem())) {
  // agent-default (not a user rule): 2026-12-30 — the offline and unit suites together reached about 5 GiB.
  return memory < 5 * 2 ** 30;
}
