import type { Pool } from "pg";
import type { BlobMeta, BlobStore, Log } from "./ports.ts";

/** Any Postgres. */
export async function postgres(pool: Pool): Promise<{ log: Log; blobs: BlobStore }> {
  // Postgres fails one of two servers that make the same table at the same moment.
  await pool.query(`SELECT pg_advisory_xact_lock(7263549); CREATE TABLE IF NOT EXISTS log_entries (name text, at bigint, entry bytea, PRIMARY KEY (name, at));
    CREATE TABLE IF NOT EXISTS log_bases (name text PRIMARY KEY, at bigint, bytes bytea);
    CREATE TABLE IF NOT EXISTS blobs (key text COLLATE "C" PRIMARY KEY, bytes bytea, etag text, uploaded bigint, http jsonb, custom jsonb)`);
  const rows = async (text: string, values: Array<unknown>) => (await pool.query({ name: text.slice(0, 60), text, values })).rows;
  const log: Log = {
    append: async (name, at, entry) =>
      (await rows("INSERT INTO log_entries VALUES ($1, $2, $3) ON CONFLICT DO NOTHING RETURNING at", [name, at, entry])).length === 1,
    read: async (name, seen = 0) => {
      // One statement sees one moment: with two, a rebase in between would leave a gap after the older base.
      const found = await rows(
        `WITH base AS (SELECT at, bytes FROM log_bases WHERE name = $1 AND at > $2)
         SELECT true AS is_base, at, bytes FROM base
         UNION ALL
         SELECT false, at, entry FROM log_entries WHERE name = $1 AND at > COALESCE((SELECT at FROM base), $2)
         ORDER BY is_base DESC, at`,
        [name, seen],
      );
      const base = found[0]?.is_base === true ? found[0] : undefined;
      return {
        ...(base !== undefined && { base: { at: Number(base.at), bytes: base.bytes } }),
        entries: found.slice(base === undefined ? 0 : 1).map(({ at, bytes }) => ({ at: Number(at), entry: bytes })),
      };
    },
    rebase: async (name, at, bytes) => {
      await rows(
        "INSERT INTO log_bases VALUES ($1, $2, $3) ON CONFLICT (name) DO UPDATE SET at = excluded.at, bytes = excluded.bytes WHERE log_bases.at < excluded.at",
        [name, at, bytes],
      );
      await rows("DELETE FROM log_entries WHERE name = $1 AND at <= $2", [name, at]);
    },
  };
  const ABOUT = "length(bytes) AS size, etag, uploaded, http, custom";
  const about = (row: Record<string, never>): BlobMeta => ({ ...(row as unknown as BlobMeta), size: Number(row["size"]), uploaded: Number(row["uploaded"]) });
  const blobs: BlobStore = {
    head: async (key) => (await rows(`SELECT ${ABOUT} FROM blobs WHERE key = $1`, [key])).map(about)[0],
    read: (key, range) =>
      ReadableStream.from(
        (async function* () {
          const [row] = await rows("SELECT substring(bytes FROM $2::int FOR $3::int) AS part FROM blobs WHERE key = $1", [key, (range?.offset ?? 0) + 1, range?.length ?? 2 ** 30]);
          yield new Uint8Array(row.part);
        })(),
      ) as ReadableStream<Uint8Array>,
    write: async (key, body, { http, custom }) => {
      const whole = Buffer.from(body instanceof Uint8Array ? body : await new Response(body).arrayBuffer());
      const [row] = await rows(
        `INSERT INTO blobs VALUES ($1, $2::bytea, md5($2::bytea), $3, $4, $5) ON CONFLICT (key) DO UPDATE SET bytes = excluded.bytes, etag = excluded.etag,
          uploaded = excluded.uploaded, http = excluded.http, custom = excluded.custom RETURNING ${ABOUT}`,
        [key, whole, Date.now(), http, custom],
      );
      return about(row);
    },
    delete: async (keys) => void (await rows("DELETE FROM blobs WHERE key = ANY($1)", [keys])),
    keys: async (prefix) => (await rows("SELECT key FROM blobs WHERE starts_with(key, $1::text) ORDER BY key", [prefix])).map(({ key }) => key),
  };
  return { log, blobs };
}
