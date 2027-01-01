import { useEffect, useState } from "react";
import type { Found } from "../src/said.ts";
import { api } from "./api.ts";
import { note } from "./note.ts";
import { ownerSignal, session } from "./owner.ts";
import type { SaidAnswer, SaidAsk, SaidThrough } from "./said-protocol.ts";

const STORE = "said";
// agent-default (not a user rule): 2027-01-02 — how long the page has been open before it gets what was said since the last visit, and how long all of it stays in memory after a search.
const SETTLED_MS = 5000;
const MEMORY_MS = 60_000;

type Waiting = {
  resolve: (value: Extract<SaidAnswer, { kind: "done" }>["value"]) => void;
  reject: (error: Error) => void;
};
type Helper = { worker: Worker; waiting: Array<Waiting> };
let helper: Helper | undefined;

function end(why: string): void {
  const ended = helper;
  helper = undefined;
  ended?.worker.terminate();
  for (const { reject } of ended?.waiting ?? []) {
    reject(new Error(why));
  }
}

function start(): Helper | undefined {
  const owner = session?.owner;
  if (helper !== undefined || owner === undefined || ownerSignal.aborted) {
    return helper;
  }
  if (typeof Worker === "undefined" || typeof indexedDB === "undefined") {
    return undefined;
  }
  const worker = new Worker(new URL("said-worker.ts", import.meta.url), {
    type: "module",
    name: owner,
  });
  const started: Helper = { worker, waiting: [] };
  worker.addEventListener("message", ({ data }: MessageEvent<SaidAnswer>) => {
    if (data.kind === "done") {
      started.waiting.shift()?.resolve(data.value);
    } else if (helper === started) {
      // iOS can end the connection to its storage while the app is in the background; only a new one works after that.
      end(data.why);
    }
  });
  worker.addEventListener("error", ({ message }) => {
    if (helper === started) {
      end(message);
    }
  });
  helper = started;
  return started;
}

async function ask(question: SaidAsk): Promise<Extract<SaidAnswer, { kind: "done" }>["value"]> {
  const started = start();
  if (started === undefined) {
    return undefined;
  }
  return new Promise((resolve, reject) => {
    started.waiting.push({ resolve, reject });
    started.worker.postMessage(question);
  });
}

const throughOf = (value: Awaited<ReturnType<typeof ask>>): SaidThrough | undefined =>
  Array.isArray(value) ? undefined : value;

let getting: Promise<void> | undefined;

async function getNew(): Promise<void> {
  let at = throughOf(await ask({ kind: "through" }));
  while (at?.more === true) {
    const after = at.through;
    const page = await api.saidAfter(after, ownerSignal);
    at = throughOf(await ask({ kind: "add", after, page }));
  }
}

/** Gets what was said since the last time. Without it, a search finds it at the server. */
function refresh(): void {
  getting ??= getNew()
    .catch((error: unknown) => note("said not kept", { why: String(error) }))
    .finally(() => {
      getting = undefined;
      rest();
    });
}

let resting: ReturnType<typeof setTimeout> | undefined;
let isSearching = false;
function rest(): void {
  clearTimeout(resting);
  if (!isSearching) {
    resting = setTimeout(() => {
      if (getting === undefined) {
        end("No search");
      }
    }, MEMORY_MS);
  }
}

/** Keeps on the device what was said in the owner's own threads, for the next search. */
export function useSaidKept(isReady: boolean): void {
  useEffect(() => {
    if (!isReady) {
      return undefined;
    }
    const settled = setTimeout(refresh, SETTLED_MS);
    return () => clearTimeout(settled);
  }, [isReady]);
}

const NOTHING: ReadonlyArray<Found> = [];

/** What was said in the owner's own threads, found on the device while the server still searches. Mounted while Search is open. */
export function useSaidHere(query: string): ReadonlyArray<Found> {
  const [last, setLast] = useState({ query: "", found: NOTHING });
  useEffect(() => {
    isSearching = true;
    clearTimeout(resting);
    ask({ kind: "load" }).catch(() => {});
    refresh();
    return () => {
      isSearching = false;
      rest();
    };
  }, []);
  useEffect(() => {
    if (query === "") {
      return undefined;
    }
    let isWanted = true;
    const show = (found: ReadonlyArray<Found>) => {
      if (isWanted) {
        setLast({ query, found });
      }
    };
    ask({ kind: "search", query }).then(
      (found) => show(Array.isArray(found) ? found : NOTHING),
      () => show(NOTHING),
    );
    return () => {
      isWanted = false;
    };
  }, [query]);
  // The answer to the next letter comes within a frame or two; without the last one, the list would blink at each.
  return query !== "" && (query.startsWith(last.query) || last.query.startsWith(query))
    ? last.found
    : NOTHING;
}

ownerSignal.addEventListener("abort", () => {
  end("Signed out");
  if (typeof indexedDB !== "undefined") {
    indexedDB.deleteDatabase(STORE);
  }
});
