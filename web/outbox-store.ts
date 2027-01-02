import { isStoredObject } from "./unsent.ts";

/**
 * The device's second copy of what waits to be sent, and the only one of the files it brings. `localStorage` is written
 * at once but says nothing when the device could not keep a value; IndexedDB confirms each write.
 */
const NAME = "outbox";
const SENDS = "sends";
const FILES = "files";

export type Stamp = { at: number; generation?: string };
/** `gone`: what was there has been sent or taken back since. `failed`: the device can't keep it. */
export type Stored = "kept" | "gone" | "failed";
export type StoredFile = {
  file: File;
  draft: string;
  to: string | undefined;
  owner?: string;
  at: number;
};

/** Whether files outlast the page here. */
export const keepsFiles = (): boolean => typeof indexedDB !== "undefined";

let opening: Promise<IDBDatabase> | undefined;

function open(): Promise<IDBDatabase> {
  opening ??= new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(NAME, 1);
    request.addEventListener("upgradeneeded", () => {
      request.result.createObjectStore(SENDS);
      request.result.createObjectStore(FILES);
    });
    request.addEventListener("success", () => {
      const db = request.result;
      const close = () => {
        db.close();
        opening = undefined;
      };
      db.addEventListener("close", close);
      db.addEventListener("versionchange", close);
      resolve(db);
    });
    request.addEventListener("error", () => reject(request.error ?? new Error("No storage")));
    request.addEventListener("blocked", () => reject(new Error("The storage is in use")));
  }).catch((error: unknown) => {
    opening = undefined;
    throw error;
  });
  return opening;
}

type Work<T> = (store: IDBObjectStore, done: (value: T) => void) => void;

async function attempt<T>(name: string, mode: IDBTransactionMode, work: Work<T>, none: T) {
  const db = await open();
  return new Promise<T>((resolve, reject) => {
    let value = none;
    const transaction = db.transaction(name, mode, { durability: "strict" });
    transaction.addEventListener("complete", () => resolve(value));
    transaction.addEventListener("abort", () =>
      reject(transaction.error ?? new Error("Browser storage failed")),
    );
    work(transaction.objectStore(name), (found) => {
      value = found;
    });
  });
}

/** What `work` gives, once the device has all of it. Undefined when it can't. */
async function within<T>(
  name: string,
  mode: IDBTransactionMode,
  work: Work<T>,
  none: T,
): Promise<{ value: T } | undefined> {
  if (!keepsFiles()) {
    return undefined;
  }
  try {
    return { value: await attempt(name, mode, work, none) };
  } catch {
    // iOS can end the connection to its storage while the app is in the background; only a new one works after that.
    opening = undefined;
  }
  try {
    return { value: await attempt(name, mode, work, none) };
  } catch {
    opening = undefined;
    return undefined;
  }
}

/** Whether `value` may be `owner`'s. Either is unnamed until the Worker has said who is signed in. */
export const isFor = (value: { owner?: unknown }, owner: string | undefined): boolean =>
  value.owner === undefined || owner === undefined || value.owner === owner;

export const isSameStamp = (one: unknown, other: Stamp): boolean =>
  isStoredObject(one) && one.at === other.at && one.generation === other.generation;

/** Keeps `value` for `key`. With `isUpdate`, only while its earlier copy is still there. */
export async function keepSend(
  key: string,
  value: Stamp & { owner?: string },
  isUpdate: boolean,
): Promise<Stored> {
  const result = await within<Stored>(
    SENDS,
    "readwrite",
    (store, done) => {
      if (!isUpdate) {
        store.put(value, key);
        done("kept");
        return;
      }
      const read = store.get(key);
      read.addEventListener("success", () => {
        if (isSameStamp(read.result, value)) {
          store.put(value, key);
          done("kept");
        } else {
          done("gone");
        }
      });
    },
    "failed",
  );
  return result?.value ?? "failed";
}

/** The copy under `key`, or that there is none; undefined when the device doesn't say. */
export const sendAt = (key: string): Promise<{ value: unknown } | undefined> =>
  within<unknown>(
    SENDS,
    "readonly",
    (store, done) => {
      const read = store.get(key);
      read.addEventListener("success", () => done(read.result));
    },
    undefined,
  );

export async function dropSend(key: string, stamp: Stamp): Promise<void> {
  await within<void>(
    SENDS,
    "readwrite",
    (store) => {
      const read = store.get(key);
      read.addEventListener("success", () => {
        if (isSameStamp(read.result, stamp)) {
          store.delete(key);
        }
      });
    },
    undefined,
  );
}

export async function sendsKept(): Promise<Map<string, unknown>> {
  const found = await within<Map<string, unknown>>(
    SENDS,
    "readonly",
    (store, done) => {
      const all = new Map<string, unknown>();
      const walk = store.openCursor();
      walk.addEventListener("success", () => {
        const at = walk.result;
        if (at !== null) {
          if (typeof at.key === "string") {
            all.set(at.key, at.value);
          }
          at.continue();
        }
      });
      done(all);
    },
    new Map(),
  );
  return found?.value ?? new Map<string, unknown>();
}

/** Files that came from here, and so are here already. */
const fromHere = new WeakSet<File>();

export async function keepFile(id: string, stored: StoredFile): Promise<void> {
  if (fromHere.has(stored.file)) {
    return;
  }
  await within<void>(FILES, "readwrite", (store) => void store.put(stored, id), undefined);
}

const isStoredFile = (value: unknown): value is StoredFile =>
  value !== null &&
  typeof value === "object" &&
  "file" in value &&
  value.file !== null &&
  typeof value.file === "object" &&
  "arrayBuffer" in value.file &&
  "draft" in value &&
  typeof value.draft === "string" &&
  (!("owner" in value) || typeof value.owner === "string");

/** The file that was picked for the chip `id`, if the device still has it for `owner`. */
export async function fileAt(
  id: string,
  owner: string | undefined,
): Promise<StoredFile | undefined> {
  const found = await within<unknown>(
    FILES,
    "readonly",
    (store, done) => {
      const read = store.get(id);
      read.addEventListener("success", () => done(read.result));
    },
    undefined,
  );
  const stored = found?.value;
  if (!isStoredFile(stored) || !isFor(stored, owner)) {
    return undefined;
  }
  // WebKit's File reads from the record, and an upload of one whose record was replaced or dropped hangs without an error.
  const { name, type, lastModified } = stored.file;
  const bytes = await stored.file.arrayBuffer().catch(() => undefined);
  if (bytes === undefined) {
    return undefined;
  }
  const file = new File([bytes], name, { type, lastModified });
  fromHere.add(file);
  return { ...stored, file };
}

export async function dropFile(id: string): Promise<void> {
  await within<void>(FILES, "readwrite", (store) => void store.delete(id), undefined);
}

/** Takes off the device what is not `owner`'s, and files picked before `since`. */
export async function tidyStore(owner: string, since: number): Promise<void> {
  const isOld = (value: unknown, dated: boolean) =>
    !isStoredObject(value) ||
    !isFor(value, owner) ||
    (dated && (typeof value["at"] !== "number" || value["at"] < since));
  for (const name of [SENDS, FILES]) {
    await within<void>(
      name,
      "readwrite",
      (store) => {
        const walk = store.openCursor();
        walk.addEventListener("success", () => {
          const at = walk.result;
          if (at !== null) {
            if (isOld(at.value, name === FILES)) {
              at.delete();
            }
            at.continue();
          }
        });
      },
      undefined,
    );
  }
}

/** Takes all of it off the device, as the sign-in ends. */
export async function forgetStore(): Promise<void> {
  for (const name of [SENDS, FILES]) {
    await within<void>(name, "readwrite", (store) => void store.clear(), undefined);
  }
}
