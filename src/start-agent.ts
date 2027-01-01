import { exports } from "cloudflare:workers";
import type { Agent } from "./agent";

/** A reset breaks the RPC stub, but the same initial task has the same operation ID on a fresh one. */
async function afterReset<T>(start: () => Promise<T>): Promise<T> {
  try {
    return await start();
  } catch (error) {
    if (!(
      error instanceof Error &&
      error.message.includes("Internal error in Durable Object storage caused object to be reset")
    )) {
      throw error;
    }
    // agent-default (not a user rule): 2026-12-30 — one replay for a storage reset.
    return start();
  }
}

/** To measure what an agent beside its machine gains and loses; removed once that is decided. */
const MEASURED_WEST = "Placed west: ";

export function startAgent(...args: Parameters<Agent["start"]>) {
  const [{ id, name }] = args;
  const near = name?.startsWith(MEASURED_WEST) ? { locationHint: "wnam" as const } : undefined;
  return afterReset(() => exports.Agent.getByName(id, near).start(...args));
}

export function startIdleAgent(...args: Parameters<Agent["startIdle"]>) {
  return afterReset(() => exports.Agent.getByName(args[0].id).startIdle(...args));
}
