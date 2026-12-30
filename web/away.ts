import { useCallback, useMemo, useLayoutEffect, useRef } from "react";
import type { AgentRow } from "../clients/pi-roam/agent-row.ts";
import { ancestorsOf } from "../clients/pi-roam/agent-tree.ts";
import { api } from "./api.ts";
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
export function useArchive(refresh: () => Promise<void>) {
  const { press } = useHeld();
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
        send: async () => {
          const results = await Promise.allSettled(
            agents.map(({ id, ends, busy }) => api.archive(id, ends, busy)),
          );
          await refresh();
          const refused = results.find((result) => result.status === "rejected");
          if (refused !== undefined) {
            throw refused.reason;
          }
          const warnings = results.flatMap((result) =>
            result.status === "fulfilled" ? (result.value.warnings ?? []) : [],
          );
          if (warnings.length > 0) {
            throw new Error(warnings.join(" · "));
          }
        },
      });
    },
    [press, refresh],
  );
}

/** Puts an agent out of sight until a time, or without one until it has something new, with a moment to take it back. */
export function usePutOff(refresh: () => Promise<void>) {
  const { press } = useHeld();
  return useCallback(
    ({ id, name }: Pick<AgentRow, "id" | "name">, until: number | undefined) => {
      const pressedAt = Date.now();
      press(`${LATER}${id}${until === undefined ? "" : ` ${until}`}`, {
        said: until === undefined ? "Back when new" : `Back ${dueWords(until, pressedAt)}`,
        about: name,
        ms: HOLD_MS,
        send: async () => {
          await api.later(id, until ?? "news", Date.now() - pressedAt);
          await refresh();
        },
      });
    },
    [press, refresh],
  );
}

/** Brings back what was archived or put off, also when that press is still held and would else go through later. */
export function useBringBack(agents: ReadonlyArray<AgentRow>) {
  const { presses, undo, sendNow } = useHeld();
  const current = useRef(agents);
  useLayoutEffect(() => {
    current.current = agents;
  }, [agents]);
  return useMemo(() => {
    const restore = async (id: string) => {
      const family = new Set([id, ...ancestorsOf(current.current, id)]);
      const held = [...presses.keys()].find((key) =>
        archivedBy(key).some((one) => family.has(one)),
      );
      if (held !== undefined && archivedBy(held).length === 1) {
        undo(held);
        return;
      }
      if (held !== undefined) {
        // The others that were archived with it stay so.
        await sendNow(held);
      }
      await api.restore(id);
    };
    const show = async (id: string) => {
      const held = [...presses.keys()].find(
        (key) => key.startsWith(LATER) && key.slice(LATER.length).split(" ")[0] === id,
      );
      if (held === undefined) {
        await api.later(id, null);
      } else {
        undo(held);
      }
    };
    return { restore, show };
  }, [presses, undo, sendNow]);
}
