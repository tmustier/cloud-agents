import type { AgentRow } from "../clients/pi-roam/agent-row.ts";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const SHORT = /^[0-9a-f]{8}$/;
// An id on its own: not part of an address, a path, a word or a link's text.
const ID_IN_TEXT =
  /(?<![\w/\-[(.#@=?&:])([0-9a-f]{8}(?:-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})?)(?![\w\-\]])/g;
const CODE = /(```[\s\S]*?(?:```|$)|`[^`\n]*`)/;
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

/** `text` with each agent id outside code as a link to that agent, which `Link` draws with its name. */
export function linkAgents(text: string, agents: ReadonlyArray<Pick<AgentRow, "id">>): string {
  return text
    .split(CODE)
    .map((piece, index) =>
      index % 2 === 1
        ? piece
        : piece.replaceAll(ID_IN_TEXT, (written: string) => {
            const id = agentIdOf(written, agents);
            return id === undefined ? written : `[${written}](/a/${id})`;
          }),
    )
    .join("");
}

/** Whether an address is a file on an agent's own machine, which nobody else can open. */
export const isOnMachine = (address: string): boolean =>
  /^(?:file:|\/(?:cloud|workspace|tmp|root|home)\/)/.test(address);
