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
};

/** Something screens ask the Worker, and what it last answered. All that show it share one answer. */
export class Question<T> {
  readonly #name: string;
  readonly #read: (note: (value: T) => void) => Promise<T>;
  readonly #device: Options<T>["device"];
  readonly #restore: Options<T>["restore"];
  readonly isFinal: boolean;
  readonly #listeners = new Set<() => void>();
  readonly #pending = new Set<Array<(value: T) => T>>();
  #known: Known<T> | undefined;
  #underway: Promise<void> | undefined;
  /** Counts what was asked, so that an answer to something older never takes the place of a newer one. */
  #asked = 0;
  #answered = 0;
  #failed = 0;
  #isAgain = false;

  constructor(
    name: string,
    read: (note: (value: T) => void) => Promise<T>,
    { device, restore, isFinal = false }: Options<T> = {},
  ) {
    this.#name = name;
    this.#read = read;
    this.#device = device;
    this.#restore = restore;
    this.isFinal = isFinal;
    onForget(() => this.#forget());
  }

  /** What is known now: from this page, or else from the device. */
  readonly known = (): Known<T> => {
    if (this.#known === undefined) {
      const value =
        this.#device === undefined ? undefined : answerOnDevice<T>(this.#name, this.#restore);
      this.#known = { value, isWhole: false, problem: undefined, isAsked: false };
    }
    return this.#known;
  };

  readonly listen = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
      const { value, problem } = this.known();
      if (this.#listeners.size === 0 && value !== undefined && problem !== undefined) {
        this.#tell({ problem: undefined });
      }
    };
  };

  /** Asks the Worker, unless it is being asked already. */
  readonly look = (): Promise<void> =>
    this.#isAnswered() ? Promise.resolve() : (this.#underway ?? this.refresh());

  /** Asks once more, once for all that want it: an answer still awaited from before the page was out of sight may never come. */
  readonly again = (): void => {
    if (!this.#isAgain && !this.#isAnswered()) {
      this.#isAgain = true;
      queueMicrotask(() => {
        this.#isAgain = false;
        if (!this.#isAnswered()) {
          void this.refresh();
        }
      });
    }
  };

  /** Asks the Worker for what is so from now on, as after a change. */
  readonly refresh = (): Promise<void> => {
    if (!stillSignedInHere()) {
      return Promise.resolve();
    }
    this.#asked += 1;
    const turn = this.#asked;
    const patches: Array<(value: T) => T> = [];
    this.#pending.add(patches);
    const note = (value: T) => {
      if (turn >= this.#answered) {
        this.#note(
          patches.reduce((next, patch) => patch(next), value),
          turn,
        );
      }
    };
    const underway = this.#read(note)
      .then(note, (error: unknown) => {
        if (turn >= this.#answered && turn >= this.#failed) {
          this.#failed = turn;
          this.#tell({ problem: problemOf(error) });
        }
      })
      .finally(() => {
        this.#pending.delete(patches);
        if (this.#underway === underway) {
          this.#underway = undefined;
          this.#tell({ isAsked: false });
        }
      });
    this.#underway = underway;
    this.#tell({ isAsked: true });
    return underway;
  };

  /** Notes a change that this page made, ahead of the Worker's word for it. */
  change(to: (value: T) => T): void {
    const { value } = this.known();
    if (value !== undefined) {
      this.#asked += 1;
      this.#note(to(value), this.#asked);
    }
  }

  /** Applies a confirmed, idempotent edit to the cache and to answers already on their way, even when only part is cached. */
  patch(to: (value: T) => T): void {
    for (const patches of this.#pending) {
      patches.push(to);
    }
    const { value } = this.known();
    if (value !== undefined) {
      this.#save(to(value), {});
    }
  }

  #save(value: T, change: Partial<Known<T>>): void {
    this.#tell({ ...change, value });
    if (this.#device !== undefined && this.#known?.value === value) {
      storeOnDevice(this.#name, this.#device(value));
    }
  }

  #note(value: T, turn: number): void {
    if (turn >= this.#answered) {
      this.#answered = turn;
      this.#save(value, { isWhole: true, ...(turn >= this.#failed && { problem: undefined }) });
    }
  }

  #isAnswered(): boolean {
    return this.isFinal && this.known().value !== undefined;
  }

  /** For when the person is signed out: what was asked before is not heard any more. */
  #forget(): void {
    this.#asked += 1;
    this.#answered = this.#asked;
    this.#underway = undefined;
    this.#pending.clear();
    this.#known = { value: undefined, isWhole: false, problem: undefined, isAsked: false };
    this.#tell({});
  }

  #tell(change: Partial<Known<T>>): void {
    this.#known = { ...this.known(), ...change };
    for (const listener of this.#listeners) {
      listener();
    }
  }
}
