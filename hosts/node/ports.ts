/** What a place to run on has to give. Everything above these is the same code on every host. */

export type Value = string | number | null | Uint8Array;

/** One object's own SQLite. It answers at once: nothing else of that object runs between two statements. */
export interface Database {
  all(sql: string, bindings: ReadonlyArray<Value>): { columns: Array<string>; rows: Array<Array<Value>>; changes: number };
  /** Runs several statements without bindings. */
  script(sql: string): void;
  readonly size: number;
  close(): void;
}

export interface ObjectStore {
  /** The caller is the only one that has this object open. */
  open(kind: string, id: string): Database;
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
