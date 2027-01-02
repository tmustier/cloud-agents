import { useCallback, useLayoutEffect, useMemo, useRef } from "react";
import type { AgentRow } from "../clients/pi-roam/shared/agent-row.ts";
import { ancestorsOf } from "../clients/pi-roam/shared/agent-tree.ts";
import { useListWrites } from "./list-writes.ts";
import type { ArchivePlan } from "./archive.ts";
import { heldKey, isActiveAction } from "./held-machine.ts";
import type { HeldAction, LaterUntil } from "./held-machine.ts";
import { HOLD_MS, useHeld } from "./held.tsx";
import { dueWords } from "./later.ts";

export type { LaterUntil } from "./held-machine.ts";

const laterOf = (until: LaterUntil): Omit<NonNullable<AgentRow["later"]>, "at"> =>
  until === "pin" ? { pin: true } : until === "news" ? {} : { until };

const laterRow = (later: AgentRow["later"]): Pick<AgentRow, "later" | "pinned"> =>
  later?.pin === true ? { later, pinned: true } : { later };

/**
 * `agents` with those that are being archived, and all they started, among the archived ones already, and those being
 * put off as if they were. Archiving ends what would wake them for good, so it is only asked for once it can't be taken
 * back.
 */
export function useWithoutAway(
  agents: ReadonlyArray<AgentRow> | undefined,
): ReadonlyArray<AgentRow> | undefined {
  const { actions } = useHeld();
  return useMemo(() => {
    const going: Array<string> = [];
    const later = new Map<string, NonNullable<AgentRow["later"]>>();
    for (const action of actions.values()) {
      if (!isActiveAction(action)) {
        continue;
      }
      if (action.target.kind === "archive") {
        going.push(...action.target.ids);
      } else if (action.target.kind === "later") {
        // Nothing cuts it short yet.
        later.set(action.target.agentId, {
          at: Number.POSITIVE_INFINITY,
          ...laterOf(action.target.until),
        });
      }
    }
    if (agents === undefined || going.length + later.size === 0) {
      return agents;
    }
    const goingSet = new Set(going);
    const parentById =
      goingSet.size === 0 ? undefined : new Map(agents.map((row) => [row.id, row.parentId]));
    const isAway = ({ id }: AgentRow): boolean => {
      if (goingSet.size === 0) {
        return false;
      }
      if (goingSet.has(id)) {
        return true;
      }
      let current = parentById?.get(id);
      const seen = new Set<string>([id]);
      while (current !== undefined && !seen.has(current)) {
        if (goingSet.has(current)) {
          return true;
        }
        seen.add(current);
        current = parentById?.get(current);
      }
      return false;
    };
    const latestArchived = Math.max(0, ...agents.map((agent) => agent.archivedAt ?? 0));
    return agents.map((agent) =>
      isAway(agent)
        ? {
            ...agent,
            archivedAt: agent.archivedAt ?? Math.max(agent.updatedAt, latestArchived + 1),
          }
        : later.has(agent.id)
          ? { ...agent, ...laterRow(later.get(agent.id)) }
          : agent,
    );
  }, [agents, actions]);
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
      const target = { kind: "archive" as const, ids: agents.map(({ id }) => id) };
      press(heldKey(target), {
        target,
        said: first.busy ? "Stopped and archived" : "Archived",
        about: agents.length === 1 ? first.name : `${agents.length} agents`,
        ms: HOLD_MS,
        send: () => writes.archive(agents),
      });
    },
    [press, writes],
  );
}

/** Puts an agent off, with a moment to take it back. */
export function usePutOff() {
  const { press } = useHeld();
  const writes = useListWrites();
  return useCallback(
    ({ id, name }: Pick<AgentRow, "id" | "name">, until: LaterUntil) => {
      const pressedAt = Date.now();
      const target = { kind: "later" as const, agentId: id, until };
      press(heldKey(target), {
        target,
        said:
          until === "pin"
            ? "Pinned for later"
            : until === "news"
              ? "Hidden until there’s news"
              : `Back ${dueWords(until, pressedAt)}`,
        about: name,
        ms: HOLD_MS,
        send: () => writes.later(id, { at: pressedAt, ...laterOf(until) }),
      });
    },
    [press, writes],
  );
}

/** Brings back what was archived or put off, also when that press is still held and would else go through later. */
export function useBringBack(agents: ReadonlyArray<AgentRow>) {
  const { actions, undo, sendNow } = useHeld();
  const writes = useListWrites();
  const current = useRef({ agents, actions });
  useLayoutEffect(() => {
    current.current = { agents, actions };
  }, [agents, actions]);
  return useMemo(() => {
    const cancelOrWait = async (matches: (action: HeldAction) => boolean) => {
      const changes = [...current.current.actions.values()].filter(
        (action) => isActiveAction(action) && matches(action),
      );
      const sending = changes.filter(
        (action) =>
          (action.target.kind === "archive" && action.target.ids.length > 1) ||
          action.phase !== "holding" ||
          !undo(action.key),
      );
      await Promise.all(sending.map((action) => sendNow(action.key)));
      return changes.length > 0 && sending.length === 0;
    };
    const restore = async (id: string) => {
      const family = new Set([id, ...ancestorsOf(current.current.agents, id)]);
      const cancelled = await cancelOrWait(
        (action) =>
          action.target.kind === "archive" && action.target.ids.some((one) => family.has(one)),
      );
      if (!cancelled) {
        await writes.restore(id);
      }
    };
    const show = async (id: string) => {
      const cancelled = await cancelOrWait(
        (action) => action.target.kind === "later" && action.target.agentId === id,
      );
      if (!cancelled) {
        await writes.later(id, undefined);
      }
    };
    return { restore, show };
  }, [undo, sendNow, writes]);
}
