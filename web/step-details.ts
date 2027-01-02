import { createContext } from "react";
import type { TimelineEntry } from "../src/timeline.ts";
import { api } from "./api.ts";

// agent-default (not a user rule): 2027-01-02 — as many as the server reads in one request.
const MOST_AT_ONCE = 100;

type Batch = { ids: Array<number>; done: Promise<void> };
type Read = typeof api.entries;

/** What the steps of one chat hold besides their lines, read once somebody is about to look. */
export class StepDetails {
  readonly #agent: string;
  readonly #read: Read;
  readonly #coming = new Map<number, Promise<void>>();
  readonly #watchers = new Set<() => void>();
  #found: ReadonlyMap<number, TimelineEntry> = new Map();
  #next: Batch | undefined;

  constructor(agent: string, read: Read = api.entries) {
    this.#agent = agent;
    this.#read = read;
  }

  readonly found = (): ReadonlyMap<number, TimelineEntry> => this.#found;

  readonly watch = (watcher: () => void): (() => void) => {
    this.#watchers.add(watcher);
    return () => this.#watchers.delete(watcher);
  };

  async load(ids: ReadonlyArray<number>): Promise<void> {
    await Promise.all(
      ids.flatMap((id) =>
        this.#found.has(id) ? [] : [this.#coming.get(id) ?? this.#askWithOthers(id)],
      ),
    );
  }

  ahead(ids: ReadonlyArray<number>): void {
    // Whoever opens the step asks again, and is told what went wrong then.
    this.load(ids).catch(() => {});
  }

  #askWithOthers(id: number): Promise<void> {
    if (this.#next === undefined || this.#next.ids.length === MOST_AT_ONCE) {
      const ids: Array<number> = [];
      this.#next = { ids, done: this.#answer(ids) };
    }
    const { ids, done } = this.#next;
    ids.push(id);
    this.#coming.set(id, done);
    return done;
  }

  async #answer(ids: Array<number>): Promise<void> {
    try {
      await new Promise((resolve) => {
        setTimeout(resolve, 0);
      });
      if (this.#next?.ids === ids) {
        this.#next = undefined;
      }
      const entries = await this.#read(this.#agent, ids);
      const missing = ids.map((id): TimelineEntry => ({ id, role: "tool", parts: [] }));
      this.#found = new Map([
        ...this.#found,
        ...[...missing, ...entries].map((entry) => [entry.id, entry] as const),
      ]);
      for (const watcher of this.#watchers) {
        watcher();
      }
    } finally {
      for (const id of ids) {
        this.#coming.delete(id);
      }
    }
  }
}

export const StepDetailsContext = createContext(new StepDetails(""));
