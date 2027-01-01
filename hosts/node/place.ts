import { join } from "node:path";
import { setTimeout as rest } from "node:timers/promises";
import { diskBlobs, diskObjects } from "./disk.ts";
import { loggedObjects } from "./logged.ts";
import type { BlobStore, Log, ObjectStore } from "./ports.ts";

/** Where state lives: `STATE` is empty for this disk, or the address of an S3 bucket or a Postgres. */
export async function place(
  folder: string,
  env: NodeJS.ProcessEnv,
): Promise<{ objects: ObjectStore; blobs: (name: string) => BlobStore }> {
  const state = env["STATE"] ?? "";
  if (state === "") {
    return { objects: await diskObjects(join(folder, "objects")), blobs: (name) => diskBlobs(join(folder, "blobs", name)) };
  }
  const shared = await remoteState(state, env);
  const prefix = env["STATE_PREFIX"] ?? "";
  const blobs = within(shared.blobs, prefix);
  const log: Log = {
    append: (name, ...of) => shared.log.append(prefix + name, ...of),
    read: (name) => shared.log.read(prefix + name),
    rebase: (name, ...of) => shared.log.rebase(prefix + name, ...of),
  };
  const late = Number(env["STATE_DELAY_MS"] ?? 0);
  const lagging: Log = {
    append: async (...of) => (await rest(late), await log.append(...of)),
    read: async (...of) => (await rest(late), await log.read(...of)),
    rebase: async (...of) => (await rest(late), await log.rebase(...of)),
  };
  const objects = await loggedObjects(join(folder, "objects"), late > 0 ? lagging : log, (why) => {
    console.error(why.message);
    process.exit(75);
  });
  return { objects, blobs: (name) => within(blobs, `${name}/`) };
}

export async function remoteState(state: string, env: NodeJS.ProcessEnv) {
  if (state.startsWith("postgres")) {
    const [{ default: pg }, { postgres }] = await Promise.all([import("pg"), import("./postgres.ts")]);
    return await postgres(new pg.Pool({ connectionString: state }));
  }
  if (state.startsWith("rivet:")) {
    // Rivet keeps no files, so these go to a folder that outlives the server.
    const { rivet } = await import("./rivet.ts");
    return { log: rivet(state.slice("rivet:".length)), blobs: diskBlobs(env["FILES"] ?? "") };
  }
  const { s3 } = await import("./s3.ts");
  return s3({ url: state, key: env["STATE_KEY"] ?? "", secret: env["STATE_SECRET"] ?? "", region: env["STATE_REGION"] ?? "auto" });
}

/** The part of a store whose keys begin with `prefix`. */
const within = (store: BlobStore, prefix: string): BlobStore => ({
  head: (key) => store.head(prefix + key),
  read: (key, range) => store.read(prefix + key, range),
  write: (key, ...of) => store.write(prefix + key, ...of),
  delete: (keys) => store.delete(keys.map((key) => prefix + key)),
  keys: async (of) => (await store.keys(prefix + of)).map((key) => key.slice(prefix.length)),
});
