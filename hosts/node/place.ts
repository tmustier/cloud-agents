import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { setTimeout as rest } from "node:timers/promises";
import { callAt, keyOf } from "./calls.ts";
import { directory, fallsTo, servers } from "./cluster.ts";
import { diskBlobs, diskObjects, wakesIn } from "./disk.ts";
import { loggedObjects, type Peer } from "./logged.ts";
import type { Objects, Others } from "./objects.ts";
import type { BlobStore, Log } from "./ports.ts";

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
    return {
      objects: { open: disk.open, wakes: wakesIn(await disk.open("index")) },
      blobs: (name) => diskBlobs(join(folder, "blobs", name)),
      leave: async () => {},
    };
  }
  const shared = await remoteState(state, env);
  const prefix = env["STATE_PREFIX"] ?? "cloud-agents/";
  const blobs = within(shared.blobs, prefix);
  const near: Log = {
    append: (name, ...of) => shared.log.append(prefix + name, ...of),
    read: (name, after) => shared.log.read(prefix + name, after),
    rebase: (name, ...of) => shared.log.rebase(prefix + name, ...of),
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
  const all = await servers(log, self, ended);
  const who = directory(log, self);
  const wakes = wakesIn(await logged.open(`wake/${self.id}`, ended));
  const key = keyOf(state, env["STATE_SECRET"] ?? "", prefix);
  const denied = new Map<string, string>();
  const others: Others = {
    self,
    askFor: async (of) => {
      const holder = await who.holder(of);
      if (holder !== null && holder.id !== self.id && denied.get(of) !== holder.id && (await all.isAlive(holder.id))) {
        return { peer: holder, isHolder: true };
      }
      const to = fallsTo(of, all.alive().filter((peer) => mayHold(peer, of)));
      return to === undefined || to.id === self.id ? undefined : { peer: to, isHolder: false };
    },
    wasWrong: (of, peer, isUnreachable) => {
      who.forget(of);
      denied.set(of, peer.id);
      if (isUnreachable) {
        all.suspect(peer.id);
      }
    },
    isOn: who.learned,
    lost: who.forget,
    call: (peer, call) => callAt(peer, key, call),
    took: (of, at) => {
      denied.delete(of);
      who.took(of, at);
    },
    freed: who.freed,
  };
  const mayTake = (of: string) => async (holder: Peer) => holder.id === self.id || denied.get(of) === holder.id || !(await all.isAlive(holder.id));
  const objects: Objects = { open: (name, lost) => logged.open(name, lost, mayTake(name)), wakes, others };

  const adopting = new Set<string>();
  /** Takes over the list of a server that fell silent, which also keeps that one from writing to it. */
  const adopt = async (peer: Peer) => {
    adopting.add(peer.id);
    try {
      const theirs = await logged.open(`wake/${peer.id}`, () => {});
      const ours = new Map(wakes.all().map((one) => [`${one.kind}/${one.id}`, one.at]));
      for (const { kind, id, name, at } of wakesIn(theirs).all()) {
        wakes.set(kind, id, name, Math.min(at, ours.get(`${kind}/${id}`) ?? Infinity));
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
