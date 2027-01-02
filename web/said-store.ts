import type { SaidSegment } from "./said-texts.ts";

/** What was said, on this device, stored as immutable flat typed-array inverted-index segments. */
export const SAID_STORE = "said";
const SEGMENTS = "segments";
const ABOUT = "about";
const DB_VERSION = 2;

/** Of whom it is, and which segment keys belong together: storage that was emptied meanwhile has none. */
type About = { owner: string; first: number; last: number; through: number };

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

const isSegment = (value: unknown): value is SaidSegment =>
  value !== null &&
  typeof value === "object" &&
  "docCount" in value &&
  typeof value.docCount === "number" &&
  "agentDocStart" in value &&
  ArrayBuffer.isView(value.agentDocStart) &&
  "textBytes" in value &&
  ArrayBuffer.isView(value.textBytes) &&
  "vocabBytes" in value &&
  ArrayBuffer.isView(value.vocabBytes) &&
  "prefix2" in value &&
  ArrayBuffer.isView(value.prefix2) &&
  "postBytes" in value &&
  ArrayBuffer.isView(value.postBytes) &&
  "denseSlot" in value &&
  ArrayBuffer.isView(value.denseSlot) &&
  "denseBits" in value &&
  ArrayBuffer.isView(value.denseBits);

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
    const request = indexedDB.open(SAID_STORE, DB_VERSION);
    request.addEventListener("upgradeneeded", () => {
      const db = request.result;
      if (db.objectStoreNames.contains("parts")) {
        db.deleteObjectStore("parts");
      }
      if (!db.objectStoreNames.contains(SEGMENTS)) {
        db.createObjectStore(SEGMENTS);
      }
      if (!db.objectStoreNames.contains(ABOUT)) {
        db.createObjectStore(ABOUT);
      } else {
        request.transaction?.objectStore(ABOUT).clear();
      }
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

  async all(): Promise<{ segments: Array<SaidSegment>; through: number | undefined }> {
    const transaction = this.#db.transaction([ABOUT, SEGMENTS]);
    const about = await this.#about(transaction);
    if (about === undefined) {
      return { segments: [], through: undefined };
    }
    const range = IDBKeyRange.bound(about.first, about.last);
    const kept: Array<unknown> = await answer(transaction.objectStore(SEGMENTS).getAll(range));
    const segments = kept.filter(isSegment);
    return segments.length === about.last - about.first + 1
      ? { segments, through: about.through }
      : { segments: [], through: undefined };
  }

  /** Appends a new binary segment after `after` (unless another tab has moved `through` meanwhile). Returns segment count. */
  async add(after: number | undefined, through: number, next: SaidSegment): Promise<number> {
    const transaction = this.#db.transaction([ABOUT, SEGMENTS], "readwrite");
    const done = finished(transaction);
    const store = transaction.objectStore(SEGMENTS);
    const about = await this.#about(transaction);
    let count = 0;
    if (after === undefined) {
      store.clear();
      store.put(next, 1);
      transaction
        .objectStore(ABOUT)
        .put({ owner: this.#owner, first: 1, last: 1, through } satisfies About, ABOUT);
      count = 1;
    } else if (about?.through === after) {
      const last = about.last + 1;
      store.put(next, last);
      transaction
        .objectStore(ABOUT)
        .put({ owner: this.#owner, first: about.first, last, through } satisfies About, ABOUT);
      count = last - about.first + 1;
    } else if (about !== undefined) {
      count = about.last - about.first + 1;
    }
    await done;
    return count;
  }

  /** Replaces all stored segments with one compacted segment when `through` still matches. */
  async replace(expectedThrough: number, compacted: SaidSegment): Promise<boolean> {
    const transaction = this.#db.transaction([ABOUT, SEGMENTS], "readwrite");
    const done = finished(transaction);
    const about = await this.#about(transaction);
    let replaced = false;
    if (about?.through === expectedThrough) {
      const store = transaction.objectStore(SEGMENTS);
      store.clear();
      store.put(compacted, 1);
      transaction
        .objectStore(ABOUT)
        .put(
          { owner: this.#owner, first: 1, last: 1, through: expectedThrough } satisfies About,
          ABOUT,
        );
      replaced = true;
    }
    await done;
    return replaced;
  }
}
