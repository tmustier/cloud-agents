import { expect, it } from "vite-plus/test";
import { activeBytes, memoryBudget, serializeChecks, testWorkers } from "../scripts/test-workers";

it("uses the tighter of available RAM and a cgroup limit, including no known limit", () => {
  expect(memoryBudget(0, 123)).toBe(123);
  expect(memoryBudget(456, 123)).toBe(123);
  expect(memoryBudget(123, 456)).toBe(123);
});

it("fits concurrent workers to the memory available, within the CPU allowance", () => {
  const gib = 2 ** 30;
  for (const [size, offline, unit] of [
    [2, 1, 2],
    [3, 2, 3],
    [4, 3, 3],
    [6, 4, 3],
  ] as const) {
    expect(testWorkers("offline", size * gib, 4)).toBe(offline);
    expect(testWorkers("unit", size * gib, 4)).toBe(unit);
    expect(serializeChecks(size * gib, 4)).toBe(true);
  }
  expect(serializeChecks(16 * gib, 4)).toBe(false);
  expect(testWorkers("offline", 0, 4)).toBe(1);
  expect(testWorkers("unit", 4 * gib, 1)).toBe(1);
  expect(testWorkers("offline", 16 * gib, 2)).toBe(2);
});

it("leaves room for an open preview even when Linux counts its hot pages as available", () => {
  const mib = 2 ** 20;
  const used = activeBytes(2845 * mib, `inactive_file ${1800 * mib}\nactive_file ${510 * mib}\n`);
  expect(used).toBe(1045 * mib);
  const budget = memoryBudget(3072 * mib, 2535 * mib, used);
  expect(testWorkers("offline", budget, 4)).toBe(1);
  expect(memoryBudget(3072 * mib, 1900 * mib, used)).toBe(1900 * mib);
  expect(memoryBudget(3072 * mib, 2535 * mib, 3100 * mib)).toBe(0);
});
