import { actor, setup } from "rivetkit";
import { createClient } from "rivetkit/client";
import { db } from "rivetkit/db";
import type { Log } from "./ports.ts";

type Entry = { at: number; entry: ArrayLike<number> };

/** One Rivet actor for each object, which holds its entries: node --import ... -e 'registry.start()' runs them. */
const held = actor({
  db: db({
    onMigrate: async (of) => {
      await of.execute("CREATE TABLE IF NOT EXISTS entries (at INTEGER PRIMARY KEY, entry BLOB)");
      await of.execute("CREATE TABLE IF NOT EXISTS base (one INTEGER PRIMARY KEY, at INTEGER, bytes BLOB)");
    },
  }),
  actions: {
    append: async (c, at: number, entry: Uint8Array) =>
      (await c.db.execute("INSERT INTO entries VALUES (?, ?) ON CONFLICT DO NOTHING RETURNING at", at, entry)).length === 1,
    read: async (c, seen: number) => {
      // The entries first: a rebase stores its base before it drops entries, so no gap follows the base found after them.
      const entries = (await c.db.execute("SELECT at, entry FROM entries WHERE at > ? ORDER BY at", seen)) as Array<Entry>;
      const [base] = (await c.db.execute("SELECT at, bytes FROM base WHERE at > ?", seen)) as Array<{ at: number; bytes: ArrayLike<number> }>;
      return { base, entries: base === undefined ? entries : entries.filter(({ at }) => at > base.at) };
    },
    rebase: async (c, at: number, bytes: Uint8Array) => {
      await c.db.execute("INSERT INTO base VALUES (1, ?, ?) ON CONFLICT (one) DO UPDATE SET at = excluded.at, bytes = excluded.bytes", at, bytes);
      await c.db.execute("DELETE FROM entries WHERE at <= ?", at);
    },
  },
});
export const registry = setup({ use: { held } });

export function rivet(endpoint: string): Log {
  // Rivet's client looks up the global each time, which the application may replace, as the offline tests do.
  const plain = globalThis.fetch;
  let current = plain;
  const routed: typeof fetch = (input, init) =>
    (String(input instanceof Request ? input.url : input).startsWith(endpoint) ? plain : current)(input, init);
  Object.defineProperty(globalThis, "fetch", { configurable: true, get: () => routed, set: (next) => void (current = next) });
  const client = createClient<typeof registry>({ endpoint });
  const of = (name: string) => client.held.getOrCreate([name]);
  return {
    append: async (name, at, entry) => await of(name).append(at, entry),
    read: async (name, seen = 0) => {
      const { base, entries } = await of(name).read(seen);
      return {
        ...(base && { base: { at: base.at, bytes: Uint8Array.from(base.bytes) } }),
        entries: entries.map(({ at, entry }) => ({ at, entry: Uint8Array.from(entry) })),
      };
    },
    rebase: async (name, at, bytes) => await of(name).rebase(at, bytes),
  };
}
