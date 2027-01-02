import { createHash } from "node:crypto";
import { setTimeout as rest } from "node:timers/promises";
import type { Peer } from "./logged.ts";
import type { Log } from "./ports.ts";

// agent-default (not a user rule): 2027-01-02
const BEAT_MS = 1000;
// agent-default (not a user rule): 2027-01-02
const SILENT_MS = 5000;
// agent-default (not a user rule): 2027-01-02
const SHORT_EVERY = 50;

const bytes = (value: unknown) => Buffer.from(JSON.stringify(value));
const value = (of: Uint8Array) => JSON.parse(Buffer.from(of).toString());

type Sign = { id: string; address: string; beat: number; isLeaving?: boolean } | { gone: string };
type Seen = { address: string; beat: number; at: number; isLeaving: boolean };

/**
 * Who is there. Each server writes a sign of life to one log, and takes for silent whoever it saw none from for a
 * while, by its own clock. Being wrong about that costs a moment and no data: what an object stores decides who has it.
 */
export async function servers(log: Log, self: Peer, ended: (why: Error) => void, ask: (peer: Peer, signal: AbortSignal) => Promise<"there" | "gone" | "no answer">) {
  const seen = new Map<string, Seen>();
  const gone = new Set<string>();
  const suspects = new Set<string>();
  const listeners: Array<() => void> = [];
  let last = 0;
  let beat = 0;
  let joined = Infinity;
  let isLeaving = false;

  const note = (sign: Sign) => {
    if ("gone" in sign) {
      gone.add(sign.gone);
      seen.delete(sign.gone);
      if (sign.gone === self.id) {
        ended(new Error("Another server took this one for gone, and has its list"));
      }
    } else if (!gone.has(sign.id) && seen.get(sign.id)?.beat !== sign.beat) {
      seen.set(sign.id, { address: sign.address, beat: sign.beat, at: performance.now(), isLeaving: sign.isLeaving === true });
    }
  };
  const read = async () => {
    const { base, entries } = await log.read("alive", last);
    if (base !== undefined) {
      const there: Array<Sign & { id: string }> = value(base.bytes);
      for (const id of seen.keys()) {
        if (!there.some((one) => one.id === id)) {
          seen.delete(id);
        }
      }
      if (base.at >= joined && !there.some((one) => one.id === self.id)) {
        ended(new Error(`The other servers no longer list this one (as of sign ${base.at}; it joined at ${joined})`));
      }
      there.forEach(note);
      last = base.at;
    }
    for (const { at, entry } of entries) {
      note(value(entry));
      last = at;
    }
  };
  const tell = async (sign: Sign) => {
    while (!(await log.append("alive", last + 1, bytes(sign)))) {
      await read();
    }
    last += 1;
    note(sign);
    if (last % SHORT_EVERY === 0) {
      const all = [...seen].map(([id, { address, beat: its, isLeaving: leaves }]) => ({ id, address, beat: its, isLeaving: leaves }));
      void log.rebase("alive", last, bytes(all)).catch(() => {});
    }
  };
  let turn: Promise<unknown> = Promise.resolve();
  /** One at a time, as each goes by where the log ended for the one before. */
  const inTurn = <T>(work: () => Promise<T>): Promise<T> => {
    const done = turn.then(work, work);
    turn = done.catch(() => {});
    return done;
  };
  const round = async () => {
    await inTurn(async () => {
      await read();
      await tell({ ...self, beat: ++beat, isLeaving });
      joined = Math.min(joined, last);
    });
    for (const listener of listeners) {
      listener();
    }
  };
  await round();
  // Those that ended before this one started are found out now, and not by their silence.
  /**
   * Asks a server directly. Its answer counts as a sign of life, so that a slow store, or a server too busy to write
   * to it in time, is not taken for a dead one; and a refusal is sooner news than silence.
   */
  const asked = async (id: string, address: string) => {
    const answer = await ask({ id, address }, AbortSignal.timeout(SILENT_MS));
    const one = seen.get(id);
    if (answer === "gone") {
      suspects.add(id);
    } else if (answer === "there" && one !== undefined) {
      one.at = performance.now();
    }
    return answer;
  };
  await Promise.all([...seen].map(([id, { address }]) => id !== self.id && asked(id, address)));
  void (async () => {
    const asking = new Set<string>();
    for (;;) {
      await rest(BEAT_MS);
      for (const [id, one] of seen) {
        // agent-default (not a user rule): 2027-01-02 — a sign of life that is two beats late is asked after.
        if (id !== self.id && !asking.has(id) && !one.isLeaving && !suspects.has(id) && one.address !== self.address && performance.now() - one.at > 2 * BEAT_MS) {
          asking.add(id);
          void asked(id, one.address).finally(() => asking.delete(id));
        }
      }
    }
  })();
  void (async () => {
    for (;;) {
      await rest(BEAT_MS);
      await round().catch((error) => console.error("No sign of life could be written", error));
    }
  })();

  const isSilent = (id: string, one: Seen) =>
    id !== self.id && (one.isLeaving || suspects.has(id) || one.address === self.address || performance.now() - one.at > SILENT_MS);
  /** Why a server counts as silent, for the log. */
  const whySilent = (id: string) => {
    const one = seen.get(id);
    return one === undefined
      ? "unknown"
      : one.isLeaving
        ? "it said that it leaves"
        : one.address === self.address
          ? "it had this server's address"
          : suspects.has(id)
            ? "nobody listens at its address any more"
            : `no sign of life for ${Math.round(performance.now() - one.at)} ms`;
  };
  const peers = (silent: boolean) =>
    [...seen].flatMap(([id, one]) => (isSilent(id, one) === silent ? [{ id, address: one.address }] : []));
  return {
    self,
    whySilent,
    alive: () => peers(false),
    silent: () => peers(true),
    isAlive: async (id: string) => {
      if (id !== self.id && !seen.has(id) && !gone.has(id)) {
        // One that started a moment ago.
        await inTurn(read);
      }
      const one = seen.get(id);
      return id === self.id || (one !== undefined && !isSilent(id, one));
    },
    /** Nobody listens where it was, which is sooner news than its silence. */
    suspect: (id: string) => void suspects.add(id),
    /**
     * Whether it is there, as far as can be known: its signs of life are recent, and asking it doesn't prove it gone.
     * One that gives no answer counts as there until its signs of life stop.
     */
    answers: async (peer: Peer) => {
      const one = seen.get(peer.id);
      if (peer.id === self.id || one === undefined || isSilent(peer.id, one)) {
        return peer.id === self.id;
      }
      if ((await asked(peer.id, peer.address)) === "there") {
        return true;
      }
      const now = seen.get(peer.id);
      return now !== undefined && !isSilent(peer.id, now);
    },
    gone: (id: string) => inTurn(() => tell({ gone: id })),
    leave: () => {
      isLeaving = true;
      return inTurn(() => tell({ ...self, beat: ++beat, isLeaving }));
    },
    onRound: (listener: () => void) => void listeners.push(listener),
  };
}
export type Servers = Awaited<ReturnType<typeof servers>>;

/** Of `among`, the one that `key` falls to: the same answer on every server that sees the same ones, and a fair share each. */
export const fallsTo = (key: string, among: ReadonlyArray<Peer>): Peer | undefined =>
  among
    .map((peer) => ({ peer, weight: createHash("sha256").update(`${key}\0${peer.id}`).digest("hex") }))
    .toSorted((a, b) => (a.weight < b.weight ? 1 : -1))[0]?.peer;

type Held = { at: number; peer: Peer | null };

/**
 * Which server has an object, for those that look for it. A hint: the object's own log decides, and a server asked
 * for one it doesn't have says so.
 */
export function directory(log: Log, self: Peer) {
  // agent-default (not a user rule): 2027-01-02
  const REMEMBERED = 50_000;
  const known = new Map<string, Peer | null>();
  const writing = new Map<string, Promise<void>>();
  const read = async (key: string) => {
    const { base, entries } = await log.read(`who/${key}`);
    const all: Array<Held> = [...(base ? [base.bytes] : []), ...entries.map(({ entry }) => entry)].map(value);
    return { best: all.reduce<Held | undefined>((best, one) => (best && best.at > one.at ? best : one), undefined), last: entries.at(-1)?.at ?? base?.at ?? 0 };
  };
  const write = (key: string, held: Held) => {
    const done = (writing.get(key) ?? Promise.resolve())
      .then(async () => {
        for (;;) {
          const { best, last } = await read(key);
          if (best && best.at > held.at) {
            return;
          }
          if (await log.append(`who/${key}`, last + 1, bytes(held))) {
            if ((last + 1) % 16 === 0) {
              await log.rebase(`who/${key}`, last + 1, bytes(held));
            }
            return;
          }
        }
      })
      .catch((error) => console.error(`Could not say who has ${key}`, error))
      .finally(() => void (writing.get(key) === done && writing.delete(key)));
    writing.set(key, done);
  };
  return {
    holder: async (key: string): Promise<Peer | null> => {
      const held = known.get(key);
      if (held !== undefined) {
        return held;
      }
      const found = (await read(key)).best?.peer ?? null;
      if (known.size >= REMEMBERED) {
        known.clear();
      }
      known.set(key, found);
      return found;
    },
    forget: (key: string) => void known.delete(key),
    learned: (key: string, peer: Peer) => void known.set(key, peer),
    took: (key: string, at: number) => {
      known.set(key, self);
      write(key, { at, peer: self });
    },
    freed: (key: string, at: number) => {
      known.delete(key);
      write(key, { at, peer: null });
    },
  };
}
