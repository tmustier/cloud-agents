import { useCallback, useMemo, useLayoutEffect, useRef } from "react";
import type { AgentRow } from "../clients/pi-roam/agent-row.ts";
import { ancestorsOf } from "../clients/pi-roam/agent-tree.ts";
import { useListWrites } from "./list-writes.ts";
import type { ArchivePlan } from "./archive.ts";
import { ARCHIVE, LATER, useHeld } from "./held.tsx";
import { dueWords } from "./later.ts";

// agent-default (not a user rule): 2026-12-27 — how long an agent that was archived can be had back in one press.
const HOLD_MS = 5000;

const archivedBy = (key: string) =>
  key.startsWith(ARCHIVE) ? key.slice(ARCHIVE.length).split(" ") : [];

/**
 * `agents` with those that are being archived, and all they started, among the archived ones already, and those being
 * put off as if they were. Archiving ends what would wake them for good, so it is only asked for once it can't be taken
 * back.
 */
export function useWithoutAway(
  agents: ReadonlyArray<AgentRow> | undefined,
): ReadonlyArray<AgentRow> | undefined {
  const { presses, sent } = useHeld();
  return useMemo(() => {
    const keys = [...presses.keys(), ...sent];
    const going = keys.flatMap(archivedBy);
    const later = new Map(
      keys.flatMap((key) => {
        const [id, until] = key.startsWith(LATER) ? key.slice(LATER.length).split(" ") : [];
        // Nothing cuts it short yet.
        const at = Number.POSITIVE_INFINITY;
        return id === undefined
          ? []
          : [[id, until === undefined ? { at } : { at, until: Number(until) }]];
      }),
    );
    if (agents === undefined || going.length + later.size === 0) {
      return agents;
    }
    const isAway = ({ id }: AgentRow) =>
      going.includes(id) || ancestorsOf(agents, id).some((one) => going.includes(one));
    const latestArchived = Math.max(0, ...agents.map((agent) => agent.archivedAt ?? 0));
    return agents.map((agent) =>
      isAway(agent)
        ? {
            ...agent,
            archivedAt: agent.archivedAt ?? Math.max(agent.updatedAt, latestArchived + 1),
          }
        : later.has(agent.id)
          ? { ...agent, later: later.get(agent.id) }
          : agent,
    );
  }, [agents, presses, sent]);
}

/** Archives agents in one press, with a moment to take it back. */
export function useArchive() {
  const { press } = useHeld();
  const writes = useListWrites();
  return useCallback(
    (agents: ReadonlyArray<ArchivePlan>) => {
      const [first] = agents;
      if (first === undefined) {
        return;
      }
      press(`${ARCHIVE}${agents.map(({ id }) => id).join(" ")}`, {
        said: first.busy ? "Stopped and archived" : "Archived",
        about: agents.length === 1 ? first.name : `${agents.length} agents`,
        ms: HOLD_MS,
        send: () => writes.archive(agents),
      });
    },
    [press, writes],
  );
}

/** Puts an agent out of sight until a time, or without one until it has something new, with a moment to take it back. */
export function usePutOff() {
  const { press } = useHeld();
  const writes = useListWrites();
  return useCallback(
    ({ id, name }: Pick<AgentRow, "id" | "name">, until: number | undefined) => {
      const pressedAt = Date.now();
      press(`${LATER}${id}${until === undefined ? "" : ` ${until}`}`, {
        said: until === undefined ? "Back when new" : `Back ${dueWords(until, pressedAt)}`,
        about: name,
        ms: HOLD_MS,
        send: () => writes.later(id, { at: pressedAt, until }),
      });
    },
    [press, writes],
  );
}

/** Brings back what was archived or put off, also when that press is still held and would else go through later. */
export function useBringBack(agents: ReadonlyArray<AgentRow>) {
  const { presses, sent, undo, sendNow } = useHeld();
  const writes = useListWrites();
  const current = useRef({ agents, presses, sent });
  useLayoutEffect(() => {
    current.current = { agents, presses, sent };
  }, [agents, presses, sent]);
  return useMemo(() => {
    const cancelOrWait = async (matches: (key: string) => boolean) => {
      const { presses, sent } = current.current;
      const changes = [...presses.keys(), ...sent].filter(matches);
      const sending = changes.filter(
        (key) => archivedBy(key).length > 1 || !presses.has(key) || !undo(key),
      );
      await Promise.all(sending.map(sendNow));
      return changes.length > 0 && sending.length === 0;
    };
    const restore = async (id: string) => {
      const family = new Set([id, ...ancestorsOf(current.current.agents, id)]);
      const cancelled = await cancelOrWait((key) => archivedBy(key).some((one) => family.has(one)));
      if (!cancelled) {
        await writes.restore(id);
      }
    };
    const show = async (id: string) => {
      const cancelled = await cancelOrWait(
        (key) => key.startsWith(LATER) && key.slice(LATER.length).split(" ")[0] === id,
      );
      if (!cancelled) {
        await writes.later(id, undefined);
      }
    };
    return { restore, show };
  }, [undo, sendNow, writes]);
}
