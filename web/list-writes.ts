import { createContext, use, useMemo } from "react";
import type { AgentRow } from "../clients/pi-roam/agent-row.ts";
import { collectDescendants } from "../src/protocol.ts";
import type { Sharing } from "../src/sharing.ts";
import { api } from "./api.ts";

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
function listWrites(changed: (apply?: ListChange) => void) {
  const update = (ids: ReadonlyArray<string>, patch: (row: AgentRow) => Partial<AgentRow>) => {
    const affected = new Set(ids);
    changed((rows) => rows.map((row) => (affected.has(row.id) ? { ...row, ...patch(row) } : row)));
  };
  return {
    async pin(id: string, pinned: boolean) {
      await api.pin(id, pinned);
      update([id], () => ({ pinned }));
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
        const family = new Set(collectDescendants(rows, id));
        return rows.map((row) => {
          if (row.id === id) {
            return (row.saidThrough ?? 0) > through ? row : { ...read(row), seenAt };
          }
          return family.has(row.id) && !row.askedAt && row.unread === true ? read(row) : row;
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
  };
}

export function useWritesOnChange(changed: (apply?: ListChange) => void) {
  return useMemo(() => listWrites(changed), [changed]);
}
