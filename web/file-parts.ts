import { fetchForOwner } from "./owner.ts";

// agent-default (not a user rule): 2026-12-30 — how much of a large file is asked for at a time, in bytes.
export const PART = 500_000;
// agent-default (not a user rule): 2026-12-30 — up to this size, all of a file is fetched while its beginning shows.
const MOST_AHEAD = 20_000_000;
/** How much comes with the first request for any file. */
export const STARTED = 2 * PART;
// agent-default (not a user rule): 2026-12-30 — how long it waits before it asks again for a part that didn't come.
const AGAIN_MS = 2000;
// agent-default (not a user rule): 2026-12-30 — how often it asks for one part, about half a minute's worth.
const TRIES = 15;

export type FileParts = {
  size: number;
  read: (begin: number, end: number, signal: AbortSignal) => Promise<Uint8Array>;
  /** Fetches all of it unless it is large: one part after another, so that a page someone scrolls to needn't wait for them. */
  readAhead: (signal: AbortSignal) => Promise<void>;
  /** How much of it is there, in bytes. */
  arrived: () => number;
};

/** Fetches the file at `url` in parts, each once. `start` brings its first `STARTED` bytes. */
export function partsOf(url: string, size: number, start: Promise<Uint8Array>): FileParts {
  let arrived = 0;
  const beginning = start.then(
    (bytes) => {
      if (bytes.length !== Math.min(STARTED, size)) {
        return undefined;
      }
      arrived += bytes.length;
      return bytes;
    },
    () => undefined,
  );
  const parts = new Map<number, Promise<Uint8Array>>();
  const fetchPart = async (index: number, signal: AbortSignal): Promise<Uint8Array> => {
    const from = index * PART;
    const to = Math.min(from + PART, size);
    // Someone who left before it was there comes back to a file without it.
    const begun = to <= STARTED ? await beginning : undefined;
    if (begun !== undefined) {
      return begun.subarray(from, to);
    }
    for (let tries = 1; ; tries += 1) {
      try {
        const response = await fetchForOwner(url, {
          signal,
          headers: { range: `bytes=${from}-${to - 1}` },
        });
        if (response.status === 206) {
          const bytes = new Uint8Array(await response.arrayBuffer());
          if (bytes.length === to - from) {
            arrived += bytes.length;
            return bytes;
          }
        }
      } catch {
        // The connection went, and may come back.
      }
      signal.throwIfAborted();
      if (tries === TRIES) {
        throw new Error("Part of a file didn’t come");
      }
      await new Promise((resolve) => {
        setTimeout(resolve, AGAIN_MS);
      });
    }
  };
  const part = (index: number, signal: AbortSignal): Promise<Uint8Array> => {
    const known = parts.get(index);
    if (known !== undefined) {
      return known;
    }
    const asked = fetchPart(index, signal);
    parts.set(index, asked);
    asked.catch(() => parts.delete(index));
    return asked;
  };
  return {
    size,
    arrived: () => arrived,
    read: async (begin, end, signal) => {
      if (begin === end) {
        return new Uint8Array();
      }
      const first = Math.floor(begin / PART);
      const found = await Promise.all(
        Array.from({ length: Math.ceil(end / PART) - first }, (_, at) => part(first + at, signal)),
      );
      const bytes = new Uint8Array(end - begin);
      let at = first * PART - begin;
      for (const one of found) {
        bytes.set(one.subarray(Math.max(-at, 0), end - begin - at), Math.max(at, 0));
        at += one.length;
      }
      return bytes;
    },
    readAhead: async (signal) => {
      if (size > MOST_AHEAD) {
        return;
      }
      const count = Math.ceil(size / PART);
      let next = 0;
      // agent-default (not a user rule): 2027-01-01 — 3 concurrent prefetch lanes speed up PDF warm-up without starving jumps.
      await Promise.all(
        Array.from({ length: Math.min(3, count) }, async () => {
          for (;;) {
            const index = next;
            next += 1;
            if (index >= count) {
              return;
            }
            await part(index, signal);
          }
        }),
      );
    },
  };
}
