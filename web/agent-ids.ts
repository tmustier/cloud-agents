import type { AgentRow } from "../clients/pi-roam/shared/agent-row.ts";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const SHORT = /^[0-9a-f]{8}$/;
export const ID_IN_TEXT =
  /(?<![\p{L}\p{N}\p{M}_/\-[.#@=?&:])([0-9a-f]{8}(?:-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})?)(?![\p{L}\p{N}\p{M}_/@\-\]]|\.[\p{L}\p{N}])/u;
export const AGENT_PATH =
  /^\/a\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\/?$/;

const prefixIndex = new WeakMap<ReadonlyArray<Pick<AgentRow, "id">>, Map<string, string | null>>();

function prefixesOf(agents: ReadonlyArray<Pick<AgentRow, "id">>): Map<string, string | null> {
  const cached = prefixIndex.get(agents);
  if (cached !== undefined) {
    return cached;
  }
  const map = new Map<string, string | null>();
  for (const { id } of agents) {
    const prefix = id.slice(0, 8);
    if (map.has(prefix)) {
      map.set(prefix, null);
    } else {
      map.set(prefix, id);
    }
  }
  prefixIndex.set(agents, map);
  return map;
}

/**
 * The agent `text` names: a whole agent id, or the first eight characters of exactly one known agent's. A whole id of
 * an agent the page doesn't list, such as an archived one, is still that agent.
 */
export function agentIdOf(
  text: string,
  agents: ReadonlyArray<Pick<AgentRow, "id">>,
): string | undefined {
  if (UUID.test(text)) {
    return text;
  }
  if (!SHORT.test(text)) {
    return undefined;
  }
  return prefixesOf(agents).get(text) ?? undefined;
}

/** Whether an address is a file on an agent's own machine, which nobody else can open. */
export const isOnMachine = (address: string): boolean =>
  /^(?:file:|\/(?:cloud|workspace|tmp|root|home)\/)/.test(address);
