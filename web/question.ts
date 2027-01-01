import { answerOnDevice, onForget, stillSignedInHere, storeOnDevice } from "./kept.ts";
import { problemOf } from "./problem.ts";
import type { Problem } from "./problem.ts";

/** What the page knows of an answer of the Worker. */
export type Known<T> = {
  value: T | undefined;
  /** Whether `value` is all of it, and not what the device kept of it. */
  isWhole: boolean;
  problem: Problem | undefined;
  /** Whether the Worker is being asked. */
  isAsked: boolean;
};

export type Answered<T> = Known<T> & { refresh: () => Promise<void> };

/** Whether a part of a screen that needs `known` can be drawn: with what was answered, or with why it was not. */
export const isSettled = ({ value, problem }: Pick<Known<unknown>, "value" | "problem">): boolean =>
  value !== undefined || problem !== undefined;

type Options<T> = {
  /** What the device keeps of it, so that a page opened later begins with it; without it, the page alone keeps it. */
  device?: (value: T) => T;
  /** Reads a saved answer, treating an older or damaged shape as a cache miss. */
  restore?: (raw: unknown) => T | undefined;
  /** Whether it never changes, and so is asked only once. */
  isFinal?: boolean;
  /** How long a fetched answer counts as fresh for `look()` and `again()`; `refresh()` always asks. */
  staleMs?: number;
};

/** Explicit lifecycle phase of a shared `Question<T>`. */
export type QuestionPhase<T> =
  | { readonly phase: "unloaded" }
  | { readonly phase: "empty"; readonly problem: Problem | undefined; readonly isAsked: boolean }
  | {
      readonly phase: "cached";
      readonly value: T;
      readonly problem: Problem | undefined;
      readonly isAsked: boolean;
    }
  | {
      readonly phase: "ready";
      readonly value: T;
      readonly problem: Problem | undefined;
      readonly isAsked: boolean;
    }
  | { readonly phase: "departed" };

function knownFrom<T>(state: QuestionPhase<T>): Known<T> {
  switch (state.phase) {
    case "unloaded":
    case "departed":
      return { value: undefined, isWhole: false, problem: undefined, isAsked: false };
    case "empty":
      return { value: undefined, isWhole: false, problem: state.problem, isAsked: state.isAsked };
    case "cached":
      return { value: state.value, isWhole: false, problem: state.problem, isAsked: state.isAsked };
    case "ready":
      return { value: state.value, isWhole: true, problem: state.problem, isAsked: state.isAsked };
  }
}

/** Something screens ask the Worker, and what it last answered. All that show it share one answer. */
export class Question<T> {
  readonly #name: string;
  readonly #read: (note: (value: T) => void) => Promise<T>;
  readonly #device: Options<T>["device"];
  readonly #restore: Options<T>["restore"];
  readonly #staleMs: number | undefined;
  readonly isFinal: boolean;
  readonly #listeners = new Set<() => void>();
  readonly #pending = new Set<Array<(value: T) => T>>();
  #state: QuestionPhase<T> = { phase: "unloaded" };
  #known: Known<T> | undefined;
  #underway: Promise<void> | undefined;
  #fetchedAt: number | undefined;
  /** Counts what was asked, so that an answer to something older never takes the place of a newer one. */
  #asked = 0;
  #answered = 0;
  #failed = 0;
  #isAgain = false;

  constructor(
    name: string,
    read: (note: (value: T) => void) => Promise<T>,
    { device, restore, isFinal = false, staleMs }: Options<T> = {},
  ) {
    this.#name = name;
    this.#read = read;
    this.#device = device;
    this.#restore = restore;
    this.#staleMs = staleMs;
    this.isFinal = isFinal;
    onForget(() => this.#forget());
  }

  /** Explicit current phase of this question. */
  readonly state = (): QuestionPhase<T> => {
    this.#ensureLoaded();
    return this.#state;
  };

  #ensureLoaded(): void {
    if (this.#state.phase !== "unloaded") {
      return;
    }
    const value =
      this.#device === undefined ? undefined : answerOnDevice<T>(this.#name, this.#restore);
    this.#state =
      value === undefined
        ? { phase: "empty", problem: undefined, isAsked: false }
        : { phase: "cached", value, problem: undefined, isAsked: false };
    this.#known = knownFrom(this.#state);
  }

  /** What is known now: from this page, or else from the device. */
  readonly known = (): Known<T> => {
    this.#ensureLoaded();
    this.#known ??= knownFrom(this.#state);
    return this.#known;
  };

  readonly listen = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
      this.#ensureLoaded();
      if (
        this.#listeners.size === 0 &&
        (this.#state.phase === "cached" || this.#state.phase === "ready") &&
        this.#state.problem !== undefined
      ) {
        this.#setState({ ...this.#state, problem: undefined });
      }
    };
  };

  /** Asks the Worker, unless it is being asked already or its answer is still fresh. */
  readonly look = (): Promise<void> =>
    this.#underway ?? (this.#isAnswered() || this.#isFresh() ? Promise.resolve() : this.refresh());

  /** Asks once more, once for all that want it: an answer still awaited from before the page was out of sight may never come. */
  readonly again = (): void => {
    if (
      !this.#isAgain &&
      !this.#isAnswered() &&
      !this.#isFresh() &&
      this.#state.phase !== "departed"
    ) {
      this.#isAgain = true;
      queueMicrotask(() => {
        this.#isAgain = false;
        if (!this.#isAnswered() && !this.#isFresh() && this.#state.phase !== "departed") {
          void this.refresh();
        }
      });
    }
  };

  /** Asks the Worker for what is so from now on, as after a change. */
  readonly refresh = (): Promise<void> => {
    if (this.#state.phase === "departed" || !stillSignedInHere()) {
      return Promise.resolve();
    }
    this.#ensureLoaded();
    this.#asked += 1;
    const turn = this.#asked;
    const patches: Array<(value: T) => T> = [];
    this.#pending.add(patches);
    const note = (value: T) => {
      if (this.#state.phase !== "departed" && turn >= this.#answered) {
        this.#fetchedAt = Date.now();
        this.#note(
          patches.reduce((next, patch) => patch(next), value),
          turn,
        );
      }
    };
    const underway = this.#read(note)
      .then(note, (error: unknown) => {
        if (this.#state.phase !== "departed" && turn >= this.#answered && turn >= this.#failed) {
          this.#failed = turn;
          this.#setProblem(problemOf(error));
        }
      })
      .finally(() => {
        this.#pending.delete(patches);
        if (this.#underway === underway) {
          this.#underway = undefined;
          if (this.#state.phase !== "departed") {
            this.#setAsked(false);
          }
        }
      });
    this.#underway = underway;
    this.#setAsked(true);
    return underway;
  };

  /** Notes a change that this page made, ahead of the Worker's word for it. */
  change(to: (value: T) => T): void {
    this.#ensureLoaded();
    if (this.#state.phase === "cached" || this.#state.phase === "ready") {
      this.#asked += 1;
      this.#note(to(this.#state.value), this.#asked);
    }
  }

  /** Applies a confirmed, idempotent edit to the cache and to answers already on their way, even when only part is cached. */
  patch(to: (value: T) => T): void {
    if (this.#state.phase === "departed") {
      return;
    }
    for (const patches of this.#pending) {
      patches.push(to);
    }
    this.#ensureLoaded();
    if (this.#state.phase === "cached" || this.#state.phase === "ready") {
      const next = to(this.#state.value);
      this.#setState({ ...this.#state, value: next });
      this.#persist(next);
    }
  }

  #persist(value: T): void {
    if (
      this.#device !== undefined &&
      (this.#state.phase === "cached" || this.#state.phase === "ready") &&
      this.#state.value === value
    ) {
      storeOnDevice(this.#name, this.#device(value));
    }
  }

  #note(value: T, turn: number): void {
    if (this.#state.phase === "departed" || turn < this.#answered) {
      return;
    }
    this.#ensureLoaded();
    if (this.#state.phase === "unloaded") {
      return;
    }
    this.#answered = turn;
    const problem = turn >= this.#failed ? undefined : this.#state.problem;
    this.#setState({ phase: "ready", value, problem, isAsked: this.#state.isAsked });
    this.#persist(value);
  }

  #setProblem(problem: Problem | undefined): void {
    this.#ensureLoaded();
    if (this.#state.phase === "departed" || this.#state.phase === "unloaded") {
      return;
    }
    this.#setState({ ...this.#state, problem });
  }

  #setAsked(isAsked: boolean): void {
    this.#ensureLoaded();
    if (this.#state.phase === "departed" || this.#state.phase === "unloaded") {
      return;
    }
    this.#setState({ ...this.#state, isAsked });
  }

  #isAnswered(): boolean {
    this.#ensureLoaded();
    return this.isFinal && (this.#state.phase === "cached" || this.#state.phase === "ready");
  }

  #isFresh(): boolean {
    this.#ensureLoaded();
    return (
      this.#staleMs !== undefined &&
      this.#fetchedAt !== undefined &&
      this.#state.phase === "ready" &&
      this.#state.problem === undefined &&
      Date.now() - this.#fetchedAt < this.#staleMs
    );
  }

  /** For when the person is signed out: what was asked before is not heard any more. */
  #forget(): void {
    this.#asked += 1;
    this.#answered = this.#asked;
    this.#underway = undefined;
    this.#fetchedAt = undefined;
    this.#pending.clear();
    this.#setState({ phase: "departed" });
  }

  #setState(next: QuestionPhase<T>): void {
    this.#state = next;
    this.#known = knownFrom(next);
    for (const listener of this.#listeners) {
      listener();
    }
  }
}
