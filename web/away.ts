import { useCallback, useMemo } from "react";
import type { AgentRow } from "../clients/pi-roam/agent-row.ts";
import { ancestorsOf } from "../clients/pi-roam/agent-tree.ts";
import { api } from "./api.ts";
import { ARCHIVE, useHeld } from "./held.tsx";

// agent-default (not a user rule): 2026-12-27 — how long an agent that was archived can be had back in one press.
const HOLD_MS = 5000;

/**
 * `agents` with those that are being archived, and all they started, among the archived ones already. Archiving ends
 * what would wake them for good, so it is only asked for once it can't be taken back.
 */
export function useWithoutAway(
  agents: ReadonlyArray<AgentRow> | undefined,
): ReadonlyArray<AgentRow> | undefined {
  const { presses, sent } = useHeld();
  return useMemo(() => {
    const going = [...presses.keys(), ...sent]
      .filter((key) => key.startsWith(ARCHIVE))
      .flatMap((key) => key.slice(ARCHIVE.length).split(" "));
    if (agents === undefined || going.length === 0) {
      return agents;
    }
    const isAway = ({ id }: AgentRow) =>
      going.includes(id) || ancestorsOf(agents, id).some((one) => going.includes(one));
    return agents.map((agent) =>
      isAway(agent) ? { ...agent, archivedAt: agent.archivedAt ?? agent.updatedAt } : agent,
    );
  }, [agents, presses, sent]);
}

/** Archives agents in one press, with a moment to take it back. */
export function useArchive(refresh: () => Promise<void>) {
  const { press } = useHeld();
  return useCallback(
    (agents: ReadonlyArray<Pick<AgentRow, "id" | "name">>) => {
      const [first] = agents;
      if (first === undefined) {
        return;
      }
      press(`${ARCHIVE}${agents.map(({ id }) => id).join(" ")}`, {
        said: "Archived",
        about: agents.length === 1 ? first.name : `${agents.length} agents`,
        ms: HOLD_MS,
        send: async () => {
          await Promise.all(agents.map(({ id }) => api.archive(id)));
          await refresh();
        },
      });
    },
    [press, refresh],
  );
}
