import { useEffect, useMemo, useSyncExternalStore } from "react";
import type { Found } from "../src/said.ts";
import { api } from "./api.ts";
import { note } from "./note.ts";
import { ownerSignal, session } from "./owner.ts";
import type { SaidAnswer, SaidAsk } from "./said-protocol.ts";
import { SaidTexts } from "./said-texts.ts";

const STORE = "said";
// agent-default (not a user rule): 2027-01-02 — terminate the idle sync worker thread while keeping the binary index in memory.
const WORKER_IDLE_MS = 10_000;

const engine = new SaidTexts();
let engineVersion = 0;
let booted = false;
let knownThrough: number | undefined;
const listeners = new Set<() => void>();

function notify(): void {
  engineVersion += 1;
  for (const listener of listeners) {
    listener();
  }
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

const getVersion = (): number => engineVersion;

type Waiting = {
  resolve: (value: SaidAnswer) => void;
  reject: (error: Error) => void;
};
type Helper = { worker: Worker; waiting: Array<Waiting> };
let helper: Helper | undefined;
let idleTimer: ReturnType<typeof setTimeout> | undefined;

function endWorker(why: string): void {
  clearTimeout(idleTimer);
  idleTimer = undefined;
  const ended = helper;
  helper = undefined;
  ended?.worker.terminate();
  for (const { reject } of ended?.waiting ?? []) {
    reject(new Error(why));
  }
}

function scheduleWorkerIdle(): void {
  clearTimeout(idleTimer);
  if (getting === undefined && booting === undefined && helper !== undefined) {
    idleTimer = setTimeout(() => {
      if (getting === undefined && booting === undefined) {
        endWorker("Idle");
      }
    }, WORKER_IDLE_MS);
  }
}

function startWorker(): Helper | undefined {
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
    if (data.kind === "failed") {
      if (helper === started) {
        // iOS can end the connection to its storage while the app is in the background; only a new one works after that.
        endWorker(data.why);
      }
      return;
    }
    started.waiting.shift()?.resolve(data);
  });
  worker.addEventListener("error", ({ message }) => {
    if (helper === started) {
      endWorker(message);
    }
  });
  helper = started;
  return started;
}

async function ask(question: SaidAsk): Promise<SaidAnswer | undefined> {
  const started = startWorker();
  if (started === undefined) {
    return undefined;
  }
  clearTimeout(idleTimer);
  return new Promise((resolve, reject) => {
    started.waiting.push({ resolve, reject });
    started.worker.postMessage(question);
  });
}

let booting: Promise<void> | undefined;
let getting: Promise<void> | undefined;

async function bootIndex(): Promise<void> {
  if (booted) {
    return;
  }
  const answer = await ask({ kind: "boot" });
  if (answer?.kind === "snapshot") {
    engine.setSegments(answer.segments);
    knownThrough = answer.through;
    booted = true;
    if (answer.segments.length > 0) {
      notify();
    }
  }
}

function ensureBooted(): Promise<void> {
  if (booted) {
    return Promise.resolve();
  }
  booting ??= bootIndex()
    .catch((error: unknown) => note("said not kept", { why: String(error) }))
    .finally(() => {
      booting = undefined;
      scheduleWorkerIdle();
    });
  return booting;
}

async function getNew(): Promise<void> {
  await ensureBooted();
  let after = knownThrough;
  if (after === undefined && !booted) {
    const answer = await ask({ kind: "through" });
    if (answer?.kind === "through") {
      after = answer.through;
    }
  }
  let more = true;
  while (more && !ownerSignal.aborted) {
    const page = await api.saidAfter(after, ownerSignal);
    const answer = await ask({ kind: "add", after, page });
    if (answer?.kind !== "delta") {
      break;
    }
    if (answer.compacted !== undefined) {
      engine.setSegments([answer.compacted]);
      notify();
    } else if (answer.segment !== undefined) {
      engine.addSegment(answer.segment);
      notify();
    }
    knownThrough = answer.through;
    after = answer.through;
    more = answer.more;
  }
}

/** Gets what was said since the last time. Without it, a search finds it at the server. */
function refresh(): void {
  getting ??= getNew()
    .catch((error: unknown) => note("said not kept", { why: String(error) }))
    .finally(() => {
      getting = undefined;
      scheduleWorkerIdle();
    });
}

/** Keeps on the device what was said in the owner's own threads, loaded off-thread immediately after first paint. */
export function useSaidKept(isReady: boolean): void {
  useEffect(() => {
    if (!isReady) {
      return undefined;
    }
    const frame = requestAnimationFrame(() => {
      void ensureBooted().then(() => refresh());
    });
    return () => cancelAnimationFrame(frame);
  }, [isReady]);
}

const NOTHING: ReadonlyArray<Found> = [];

/** What was said in the owner's own threads, found synchronously on the device in ~0.2 ms while the server still searches. */
export function useSaidHere(query: string): ReadonlyArray<Found> {
  const version = useSyncExternalStore(subscribe, getVersion);
  useEffect(() => {
    refresh();
  }, []);
  return useMemo(() => {
    if (query === "" || version < 0) {
      return NOTHING;
    }
    return engine.search(query);
  }, [query, version]);
}

ownerSignal.addEventListener("abort", () => {
  endWorker("Signed out");
  engine.clear();
  booted = false;
  knownThrough = undefined;
  notify();
  if (typeof indexedDB !== "undefined") {
    indexedDB.deleteDatabase(STORE);
  }
});
