import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { setTimeout as rest } from "node:timers/promises";
import { callAt, hangUp, isGone, keyOf } from "./calls.ts";
import { directory, fallsTo, servers } from "./cluster.ts";
import { diskBlobs, diskObjects, wakesIn } from "./disk.ts";
import { loggedObjects, type Peer } from "./logged.ts";
import type { Objects, Others } from "./objects.ts";
import type { BlobStore, Log } from "./ports.ts";

/** How often the store was asked, by what for, and how long that took together. */
export const stored: Record<string, { count: number; ms: number }> = {};

export type Place = {
  objects: Objects;
  blobs: (name: string) => BlobStore;
  /** What a call from another server of the setup has to show. */
  key?: string;
  /** Tells the others that this server ends, so that they don't wait for its silence. */
  leave(): Promise<void>;
};

/**
 * Where state lives: `STATE` is empty for this disk, or the address of an S3 bucket or a Postgres, which any number of
 * servers can share. Every name there begins with `STATE_PREFIX`, the setup's name. `mayHold` says which servers an
 * object may live on.
 */
export async function place(
  folder: string,
  env: NodeJS.ProcessEnv,
  address: string,
  mayHold: (peer: Peer, key: string) => boolean = () => true,
): Promise<Place> {
  const state = env["STATE"] ?? "";
  if (state === "") {
    const disk = diskObjects(join(folder, "objects"));
    const index = await disk.open("index");
    const wakes = wakesIn(index);
    // What was live when the server before this one ended is looked at now.
    index.all("UPDATE held SET at = ? WHERE at IS NULL", [Date.now()]);
    return {
      objects: { open: disk.open, wakes },
      blobs: (name) => diskBlobs(join(folder, "blobs", name)),
      leave: async () => {},
    };
  }
  const shared = await remoteState(state, env);
  const prefix = env["STATE_PREFIX"] ?? "cloud-agents/";
  const blobs = within(shared.blobs, prefix);
  const timed = async <T>(what: string, name: string, work: Promise<T>): Promise<T> => {
    const from = performance.now();
    try {
      return await work;
    } finally {
      const kind = `${what} ${name.slice(0, name.indexOf("/") < 0 ? undefined : name.indexOf("/"))}`;
      const one = (stored[kind] ??= { count: 0, ms: 0 });
      one.count++;
      one.ms += performance.now() - from;
    }
  };
  /** A store that left an entry out would have an object built on less than it was told: refused here, for all of them. */
  const whole = (name: string, after: number | undefined, found: Awaited<ReturnType<Log["read"]>>) => {
    let last = found.base?.at ?? after ?? 0;
    for (const { at } of found.entries) {
      if (at !== last + 1) {
        throw new Error(`The store gave ${name} without entry ${last + 1}`);
      }
      last = at;
    }
    return found;
  };
  const near: Log = {
    append: (name, ...of) => timed("append", name, shared.log.append(prefix + name, ...of)),
    read: (name, after) => timed("read", name, shared.log.read(prefix + name, after).then((found) => whole(name, after, found))),
    rebase: (name, ...of) => timed("rebase", name, shared.log.rebase(prefix + name, ...of)),
  };
  const late = Number(env["STATE_DELAY_MS"] ?? 0);
  const log: Log =
    late === 0
      ? near
      : {
          append: async (...of) => (await rest(late), await near.append(...of)),
          read: async (...of) => (await rest(late), await near.read(...of)),
          rebase: async (...of) => (await rest(late), await near.rebase(...of)),
        };
  const self: Peer = { id: randomUUID(), address };
  const ended = (why: Error) => {
    console.error(why.message);
    process.exit(75);
  };
  const logged = loggedObjects(join(folder, "objects"), log, self);
  const key = keyOf(state, env["STATE_SECRET"] ?? "", prefix);
  const all = await servers(log, self, ended, (peer, signal) => isGone(peer, key, signal));
  const who = directory(log, self);
  const wakes = wakesIn(await logged.open(`wake/${self.id}`, ended));
  const others: Others = {
    self,
    askFor: async (of) => {
      const holder = await who.holder(of);
      if (holder?.id === self.id) {
        // It ended here without resting, and its log still names this server.
        return undefined;
      }
      if (holder !== null && (await all.isAlive(holder.id))) {
        return holder;
      }
      const to = fallsTo(of, all.alive().filter((peer) => mayHold(peer, of)));
      return to === undefined || to.id === self.id ? undefined : to;
    },
    wasWrong: (of, peer, isUnreachable) => {
      who.forget(of);
      if (isUnreachable) {
        all.suspect(peer.id);
      }
    },
    isOn: who.learned,
    lost: who.forget,
    call: (peer, call) => callAt(peer, key, call),
    took: who.took,
    freed: who.freed,
  };
  const mayTake = async (holder: Peer) => holder.id === self.id || !(await all.isAlive(holder.id)) || !(await all.answers(holder));
  const objects: Objects = { open: (name, lost) => logged.open(name, lost, mayTake), wakes, others };

  const adopting = new Set<string>();
  /** Takes over the list of a server that fell silent, which also keeps that one from writing to it. */
  const adopt = async (peer: Peer) => {
    adopting.add(peer.id);
    console.error(`Taking over the list of ${peer.address} (${peer.id.slice(0, 8)}): ${all.whySilent(peer.id)}`);
    try {
      const theirs = await logged.open(`wake/${peer.id}`, () => {});
      const ours = new Map(wakes.all().map((one) => [`${one.kind}/${one.id}`, one]));
      // What was live there is looked at now: when it is to be woken went with that server.
      const now = Date.now();
      for (const { kind, id, name, at = now } of wakesIn(theirs).all()) {
        const here = ours.get(`${kind}/${id}`);
        if (here === undefined || here.at !== undefined) {
          wakes.set(kind, id, name, Math.min(at, here?.at ?? Infinity));
        }
      }
      await wakes.confirmed();
      await all.gone(peer.id);
      theirs.close();
      objects.woken?.();
    } catch (error) {
      console.error(`Could not take over the list of ${peer.address}`, error);
    } finally {
      adopting.delete(peer.id);
    }
  };
  all.onRound(() => {
    const alive = all.alive();
    for (const peer of all.silent()) {
      hangUp(peer);
      if (!adopting.has(peer.id) && fallsTo(`list of ${peer.id}`, alive)?.id === self.id) {
        void adopt(peer);
      }
    }
  });
  return { objects, blobs: (name) => within(blobs, `${name}/`), key, leave: all.leave };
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
