import type { SaidRow } from "../src/search-rank.ts";

/** What was said, on this device: in the order it was said, each part after the one before. */
export const SAID_STORE = "said";
const PARTS = "parts";
const ABOUT = "about";

export type Part = { rows: Array<SaidRow>; letters: Array<string>; chars: number };
/** Of whom it is, and which parts belong together: storage that was emptied meanwhile has none. */
type About = { owner: string; first: number; last: number; through: number };

// agent-default (not a user rule): 2027-01-02 — how much of it a device keeps, and how much goes in one part, which is written anew as it grows.
const KEPT_CHARS = 14_000_000;
const PART_CHARS = 1_000_000;

const isAbout = (value: unknown): value is About =>
  value !== null &&
  typeof value === "object" &&
  "owner" in value &&
  typeof value.owner === "string" &&
  "first" in value &&
  typeof value.first === "number" &&
  "last" in value &&
  typeof value.last === "number" &&
  "through" in value &&
  typeof value.through === "number";

const isPart = (value: unknown): value is Part =>
  value !== null &&
  typeof value === "object" &&
  "rows" in value &&
  Array.isArray(value.rows) &&
  "letters" in value &&
  Array.isArray(value.letters) &&
  value.rows.length === value.letters.length &&
  "chars" in value &&
  typeof value.chars === "number";

const answer = <T>(request: IDBRequest<T>): Promise<T> =>
  new Promise((resolve, reject) => {
    request.addEventListener("success", () => resolve(request.result));
    request.addEventListener("error", () => reject(request.error ?? new Error("No storage")));
  });

const finished = (transaction: IDBTransaction): Promise<void> =>
  new Promise((resolve, reject) => {
    transaction.addEventListener("complete", () => resolve());
    transaction.addEventListener("abort", () =>
      reject(transaction.error ?? new Error("Browser storage failed")),
    );
  });

export class SaidStore {
  readonly #db: IDBDatabase;
  readonly #owner: string;

  constructor(db: IDBDatabase, owner: string) {
    this.#db = db;
    this.#owner = owner;
    db.addEventListener("versionchange", () => db.close());
  }

  static async open(owner: string): Promise<SaidStore> {
    const request = indexedDB.open(SAID_STORE, 1);
    request.addEventListener("upgradeneeded", () => {
      request.result.createObjectStore(PARTS);
      request.result.createObjectStore(ABOUT);
    });
    return new SaidStore(await answer(request), owner);
  }

  async #about(transaction: IDBTransaction): Promise<About | undefined> {
    const about: unknown = await answer(transaction.objectStore(ABOUT).get(ABOUT));
    return isAbout(about) && about.owner === this.#owner ? about : undefined;
  }

  /** The last message it has. */
  async through(): Promise<number | undefined> {
    return (await this.#about(this.#db.transaction(ABOUT)))?.through;
  }

  async all(): Promise<{ parts: Array<Part>; through: number | undefined }> {
    const transaction = this.#db.transaction([ABOUT, PARTS]);
    const about = await this.#about(transaction);
    if (about === undefined) {
      return { parts: [], through: undefined };
    }
    const range = IDBKeyRange.bound(about.first, about.last);
    const kept: Array<unknown> = await answer(transaction.objectStore(PARTS).getAll(range));
    const parts = kept.filter(isPart);
    return parts.length === about.last - about.first + 1
      ? { parts, through: about.through }
      : { parts: [], through: undefined };
  }

  /** Adds what came after message `after`, unless another tab has done so meanwhile. */
  async add(after: number | undefined, through: number, next: Part): Promise<void> {
    const transaction = this.#db.transaction([ABOUT, PARTS], "readwrite");
    const done = finished(transaction);
    const store = transaction.objectStore(PARTS);
    const about = await this.#about(transaction);
    if (after === undefined) {
      store.clear();
      store.put(next, 1);
      transaction
        .objectStore(ABOUT)
        .put({ owner: this.#owner, first: 1, last: 1, through } satisfies About, ABOUT);
    } else if (about?.through === after) {
      let { first, last } = about;
      const before: unknown = await answer(store.get(last));
      if (isPart(before) && before.chars + next.chars <= PART_CHARS) {
        store.put(
          {
            rows: [...before.rows, ...next.rows],
            letters: [...before.letters, ...next.letters],
            chars: before.chars + next.chars,
          } satisfies Part,
          last,
        );
      } else {
        last += 1;
        store.put(next, last);
        if ((last - first) * PART_CHARS > KEPT_CHARS) {
          store.delete(first);
          first += 1;
        }
      }
      transaction
        .objectStore(ABOUT)
        .put({ owner: this.#owner, first, last, through } satisfies About, ABOUT);
    }
    await done;
  }
}
