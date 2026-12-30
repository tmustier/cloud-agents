import { createHash } from "node:crypto";
import { ListChanges } from "./list-changes";
import type { ApprovalRecord } from "./approvals";
import type { AgentRecord } from "./protocol";
import { forMember } from "./sharing";

// agent-default (not a user rule): 2026-12-30 — group revisions into roughly 4 KiB writes.
const PER_PAGE = 32;

type Entry = { id: string; revision: number; digest: string | null };

export const listDigest = (value: AgentRecord | ReadonlyArray<ApprovalRecord>): string =>
  createHash("sha256").update(JSON.stringify(value)).digest("base64url");

function restore(kv: SyncKvStorage, key: string) {
  let epoch = kv.get<string>(key);
  const entries: Array<Entry> = [];
  if (epoch === undefined) {
    epoch = crypto.randomUUID();
    kv.put(key, epoch);
  } else {
    for (const [name, page] of kv.list<Array<Entry>>({ prefix: `${key}/` })) {
      const start = Number(name.slice(key.length + 1));
      for (const [offset, entry] of page.entries()) {
        entries[start + offset] = entry;
      }
    }
  }
  return {
    key,
    entries,
    index: new Map(entries.map(({ id }, i) => [id, i])),
    changes: new ListChanges(epoch, [...entries]),
    readThrough: undefined as string | undefined,
  };
}

/** Checkpoint only what list readers have been offered. The first read of an incarnation
 * compares the actual rows, including changes by a Worker that never maintained a cursor. */
export class PublishedList {
  #known: ReturnType<typeof restore> | undefined;
  readonly #scope: "own" | "shared";

  constructor(scope: "own" | "shared") {
    this.#scope = scope;
  }

  since(
    storage: DurableObjectStorage,
    owner: string,
    rows: ReadonlyMap<string, AgentRecord>,
    writes: ListChanges,
    since?: string,
  ) {
    const key = `list-v1/${this.#scope}/${encodeURIComponent(owner)}`;
    if (this.#known?.key !== key) {
      this.#known = restore(storage.kv, key);
    }
    const snapshot = this.#known;
    const { cursor, ids } = writes.since(snapshot.readThrough);
    if (ids?.length === 0) {
      return snapshot.changes.since(since);
    }
    try {
      const dirty = new Set<number>();
      for (const id of ids ?? new Set([...rows.keys(), ...snapshot.index.keys()])) {
        const row = rows.get(id);
        const digest =
          row === undefined
            ? null
            : listDigest(
                this.#scope === "shared" && (row.sharing === "view" || row.sharing === "prompt")
                  ? forMember(row, row.sharing)
                  : row,
              );
        const i = snapshot.index.get(id) ?? snapshot.entries.length;
        if ((snapshot.entries[i]?.digest ?? null) === digest) {
          continue;
        }
        snapshot.entries[i] = { id, digest, revision: snapshot.changes.change(id) };
        snapshot.index.set(id, i);
        dirty.add(i - (i % PER_PAGE));
      }
      if (dirty.size > 0) {
        storage.transactionSync(() => {
          for (const start of dirty) {
            storage.kv.put(`${key}/${start}`, snapshot.entries.slice(start, start + PER_PAGE));
          }
        });
      }
      snapshot.readThrough = cursor;
      return snapshot.changes.since(since);
    } catch (error) {
      this.#known = undefined;
      throw error;
    }
  }
}
