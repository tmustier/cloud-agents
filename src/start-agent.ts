import { exports } from "cloudflare:workers";
import type { Agent } from "./agent";
import { endedWithItsObject } from "./read-again";

// A reset breaks the RPC stub; the same initial task has the same operation ID on a fresh one.
async function afterReset<T>(start: () => Promise<T>): Promise<T> {
  try {
    return await start();
  } catch (error) {
    if (!endedWithItsObject(error)) {
      throw error;
    }
    // agent-default (not a user rule): 2026-12-30 — one replay for a reset.
    return start();
  }
}

export function startAgent(...args: Parameters<Agent["start"]>) {
  return afterReset(() => exports.Agent.getByName(args[0].id).start(...args));
}

export function startIdleAgent(...args: Parameters<Agent["startIdle"]>) {
  return afterReset(() => exports.Agent.getByName(args[0].id).startIdle(...args));
}
