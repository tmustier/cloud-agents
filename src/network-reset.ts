import type { NetworkRoute, RunnerRecord } from "./runner-protocol";

export type NetworkReset = { id: string; runners: Array<string> };

export function networkReset(
  previous: NetworkRoute,
  route: NetworkRoute,
  pending: NetworkReset | undefined,
  runners: Array<RunnerRecord>,
): NetworkReset | undefined {
  if (route === previous) {
    return pending;
  }
  const ids = new Set(pending?.runners);
  if (previous !== "off") {
    for (const runner of runners) {
      if (runner.online && runner.capabilities?.includes("connect")) {
        ids.add(runner.id);
      }
    }
  }
  return { id: crypto.randomUUID(), runners: [...ids] };
}

export async function resetConnections(
  reset: NetworkReset | undefined,
  resetBrowser: () => Promise<void>,
  closeTunnels: (runner: string) => Promise<void>,
  confirm: (id: string) => Promise<void>,
): Promise<void> {
  if (reset) {
    const results = await Promise.allSettled([
      resetBrowser(),
      ...reset.runners.map((runner) => closeTunnels(runner)),
    ]);
    const failure = results.find((result) => result.status === "rejected");
    if (failure) {
      throw failure.reason;
    }
    await confirm(reset.id);
  }
}
