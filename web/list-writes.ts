import { createContext, use, useMemo } from "react";
import type { AgentRow } from "../clients/pi-roam/shared/agent-row.ts";
import { familyIn } from "../clients/pi-roam/shared/agent-tree.ts";
import type { Sharing } from "../src/sharing.ts";
import type { ArchivePlan } from "./archive.ts";
import { api } from "./api.ts";
import type { ScheduleAction, ScheduleOutcome } from "./api.ts";

type Rows = ReadonlyArray<AgentRow>;
export type ListChange = (rows: Rows) => Rows;

export const ListWrites = createContext<ReturnType<typeof listWrites> | undefined>(undefined);

export function useListWrites() {
  const writes = use(ListWrites);
  if (writes === undefined) {
    throw new Error("useListWrites needs ListWrites around it");
  }
  return writes;
}

function read(row: AgentRow): AgentRow {
  const needsYou = row.needsYou === "approval" || row.asks?.length ? row.needsYou : undefined;
  return { ...row, unread: false, needsYou };
}

/** Changes to the list confirmed by a write, until the next read from the Worker. */
export function listWrites(changed: (apply?: ListChange) => void) {
  const update = (ids: ReadonlyArray<string>, patch: (row: AgentRow) => Partial<AgentRow>) => {
    const affected = new Set(ids);
    changed((rows) => rows.map((row) => (affected.has(row.id) ? { ...row, ...patch(row) } : row)));
  };
  return {
    async pin(id: string, pinned: boolean) {
      await api.pin(id, pinned);
      update([id], () => ({ pinned }));
    },
    async orderPins(order: ReadonlyArray<string>) {
      await api.orderPins(order);
      const places = new Map(order.map((id, place) => [id, place]));
      update(order, (row) => ({ pinOrder: places.get(row.id) }));
    },
    async rename(id: string, name: string) {
      await api.rename(id, name);
      update([id], () => ({ name: name.trim() }));
    },
    async seen(id: string, through: number) {
      await api.seen(id, through);
      if (through === 0) {
        update([id], () => ({ unread: true }));
        return;
      }
      const seenAt = Date.now();
      changed((rows) => {
        const family = new Set(familyIn(rows, id));
        return rows.map((row) => {
          if (row.id === id) {
            return (row.saidThrough ?? 0) > through ? row : { ...read(row), seenAt };
          }
          return family.has(row) && !row.askedAt && row.unread === true ? read(row) : row;
        });
      });
    },
    async share(id: string, sharing: Sharing) {
      const { agents } = await api.share(id, sharing);
      update(agents, () => ({ sharing: sharing === "private" ? undefined : sharing }));
    },
    async move(id: string, project: AgentRow["project"]) {
      const { agents, sharing } = await api.move(id, project?.id ?? null);
      update(agents, () => ({ project, sharing: sharing === "private" ? undefined : sharing }));
    },
    async closePortal(id: string, port: number) {
      await api.closePortal(id, port);
      update([id], (row) => ({ portals: row.portals?.filter((one) => one.port !== port) }));
    },
    async unwatch(id: string, url: string) {
      await api.unwatch(id, url);
      update([id], (row) => ({ watches: row.watches?.filter((one) => one !== url) }));
    },
    async schedule(id: string, what: ScheduleAction, schedule: string): Promise<ScheduleOutcome> {
      const outcome = await api.schedule(id, what, schedule);
      if (outcome === "ended" || what === "stop") {
        update([id], ({ schedules }) => ({
          schedules: schedules?.filter((one) => one.id !== schedule),
        }));
      } else if (what === "pause" || what === "resume") {
        update([id], ({ schedules }) => ({
          schedules: schedules?.map((one) =>
            one.id === schedule ? { ...one, isPaused: what === "pause" } : one,
          ),
        }));
      } else {
        const now = Date.now();
        update([id], ({ schedules }) => ({
          schedules: schedules?.map((one) =>
            one.id === schedule
              ? { ...one, nextAt: now, startedAt: one.script === undefined ? undefined : now }
              : one,
          ),
        }));
      }
      return outcome;
    },
    async later(id: string, later: AgentRow["later"]) {
      await api.later(
        id,
        later === undefined ? null : (later.until ?? "news"),
        later?.pin === true,
        later === undefined ? 0 : Date.now() - later.at,
      );
      update([id], () => (later?.pin === true ? { later, pinned: true } : { later }));
    },
    async restore(id: string) {
      const { restored } = await api.restore(id);
      update(restored, () => ({ archivedAt: undefined, later: undefined }));
    },
    async archive(plans: ReadonlyArray<ArchivePlan>) {
      const results = await Promise.allSettled(
        plans.map(({ id, ends, busy }) => api.archive(id, ends, busy)),
      );
      const accepted = results.flatMap((result) =>
        result.status === "fulfilled" ? [result.value] : [],
      );
      const now = Date.now();
      update(
        accepted.flatMap(({ archived }) => archived),
        (row) => ({
          archivedAt: row.archivedAt ?? now,
          unread: false,
          needsYou: undefined,
          schedules: undefined,
          watches: undefined,
          portals: undefined,
        }),
      );
      const refused = results.find((result) => result.status === "rejected");
      if (refused !== undefined) {
        throw refused.reason;
      }
      const warnings = accepted.flatMap((result) => result.warnings ?? []);
      if (warnings.length > 0) {
        throw new Error(warnings.join(" · "));
      }
    },
  };
}

export function useWritesOnChange(changed: (apply?: ListChange) => void) {
  return useMemo(() => listWrites(changed), [changed]);
}
