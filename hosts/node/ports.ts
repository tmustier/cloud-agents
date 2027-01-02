/** What a place to run on has to give. Everything above these is the same code on every host. */

export type Value = string | number | null | Uint8Array;

/** One object's own SQLite. It answers at once: nothing else of that object runs between two statements. */
export interface Database {
  all(sql: string, bindings: ReadonlyArray<Value>): { columns: Array<string>; rows: Array<Array<Value>>; changes: number };
  /** Runs several statements without bindings. */
  script(sql: string): void;
  readonly size: number;
  /** Settles once what was committed so far would outlive this machine; `undefined` when it does already. */
  confirmed(): Promise<void> | undefined;
  /** The object waits for nothing: what was kept to answer it faster, such as pages and prepared statements, is given back. */
  quiet?(): void;
  /** Nothing more of this is stored before `first` is. */
  after?(first: Promise<void>): void;
  close(): void;
}

/**
 * A server's list of the objects it has: those that are live on it, and those at rest that it is to wake. It
 * outlives the process, so that another server can take over from one that ended.
 */
export interface Wakes {
  /** The object is live here. When it is to be woken is with the object while it is. */
  hold(kind: string, id: string, name: string | undefined): void;
  /** The object is no longer live here, and is to be woken at `at`: `undefined` for never, which takes it off the list. */
  set(kind: string, id: string, name: string | undefined, at: number | undefined): void;
  /** Those at rest that are due by `now`, and when the next one is. */
  due(now: number): { due: Array<Wake>; next?: number };
  /** All of them; those that are live have no time. */
  all(): Array<Omit<Wake, "at"> & { at?: number }>;
  confirmed(): Promise<void> | undefined;
}
export type Wake = { kind: string; id: string; name?: string; at: number };

export type BlobMeta = {
  size: number;
  etag: string;
  uploaded: number;
  http: Record<string, string>;
  custom: Record<string, string>;
};

export interface BlobStore {
  head(key: string): Promise<BlobMeta | undefined>;
  read(key: string, range?: { offset: number; length: number }): ReadableStream<Uint8Array>;
  write(
    key: string,
    body: ReadableStream<Uint8Array> | Uint8Array,
    meta: Pick<BlobMeta, "http" | "custom">,
  ): Promise<BlobMeta>;
  delete(keys: ReadonlyArray<string>): Promise<void>;
  /** In the order of their UTF-8 bytes. */
  keys(prefix: string): Promise<Array<string>>;
}

/**
 * All that a place has to offer for objects to outlive the machine they run on: numbered entries, of which the first
 * to be written under a number stays. Two servers that both take themselves for the owner can't both write the next one.
 */
export interface Log {
  /** Answers `false` when there is an entry `at` already. */
  append(name: string, at: number, entry: Uint8Array): Promise<boolean>;
  /**
   * The newest base, and the entries after it in order. With `after`, only what is newer than that entry. Whatever is
   * appended or rebased meanwhile, no entry is missing between the base, or `after`, and the last one given.
   */
  read(name: string, after?: number): Promise<{ base?: { at: number; bytes: Uint8Array }; entries: Array<{ at: number; entry: Uint8Array }> }>;
  /** Stores what all entries up to `at` come to, which may then go. */
  rebase(name: string, at: number, bytes: Uint8Array): Promise<void>;
}
