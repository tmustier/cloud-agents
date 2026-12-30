import type { AgentRow } from "../clients/pi-roam/shared/agent-row.ts";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const SHORT = /^[0-9a-f]{8}$/;
export const ID_IN_TEXT =
  /(?<![\p{L}\p{N}\p{M}_/\-[.#@=?&:])([0-9a-f]{8}(?:-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})?)(?![\p{L}\p{N}\p{M}_/@\-\]]|\.[\p{L}\p{N}])/u;
export const AGENT_PATH =
  /^\/a\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\/?$/;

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
  const found = agents.filter((agent) => agent.id.startsWith(text));
  return found.length === 1 ? found[0]?.id : undefined;
}

/** Whether an address is a file on an agent's own machine, which nobody else can open. */
export const isOnMachine = (address: string): boolean =>
  /^(?:file:|\/(?:cloud|workspace|tmp|root|home)\/)/.test(address);
