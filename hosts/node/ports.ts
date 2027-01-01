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
  close(): void;
}

export interface ObjectStore {
  /** The caller is the only one that has this object open. */
  open(kind: string, id: string): Promise<Database>;
  /** As of a `Database`, for alarms and names. */
  confirmed(): Promise<void> | undefined;
  /** When an object is to be woken; `undefined` for never. It outlives the process. */
  setAlarm(kind: string, id: string, name: string | undefined, at: number | undefined): void;
  alarm(kind: string, id: string): number | undefined;
  /** Alarms due by `now`, and when the next one is. */
  due(now: number): { due: Array<{ kind: string; id: string; name?: string; at: number }>; next?: number };
  remember(kind: string, id: string, name: string): void;
  nameOf(kind: string, id: string): string | undefined;
}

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
  /** The newest base, and the entries after it in order. */
  read(name: string): Promise<{ base?: { at: number; bytes: Uint8Array }; entries: Array<{ at: number; entry: Uint8Array }> }>;
  /** Stores what all entries up to `at` come to, which may then go. */
  rebase(name: string, at: number, bytes: Uint8Array): Promise<void>;
}
