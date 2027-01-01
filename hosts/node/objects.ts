import { createHash, randomBytes } from "node:crypto";
import { deserialize, serialize } from "node:v8";
import type { Database, ObjectStore, Value } from "./ports.ts";
import { gate, settled } from "./gate.ts";
import { LocalSocket } from "./sockets.ts";

type Any = any;
type Class = new (ctx: unknown, env: unknown) => Any;

const fromDatabase = (value: Value) =>
  value instanceof Uint8Array
    ? value.buffer.slice(value.byteOffset, value.byteOffset + value.byteLength)
    : value;
const toDatabase = (value: unknown): Value =>
  value instanceof ArrayBuffer
    ? new Uint8Array(value)
    : typeof value === "boolean"
      ? Number(value)
      : ((value ?? null) as Value);

class Cursor {
  readonly columnNames: Array<string>;
  readonly rowsWritten: number;
  readonly rowsRead: number;
  readonly #rows: Array<Array<Value>>;
  #at = 0;

  constructor(columns: Array<string>, rows: Array<Array<Value>>, written: number) {
    this.columnNames = columns;
    this.#rows = rows;
    this.rowsRead = rows.length;
    this.rowsWritten = written;
  }

  #object(row: Array<Value>) {
    return Object.fromEntries(this.columnNames.map((name, at) => [name, fromDatabase(row[at] ?? null)]));
  }

  next() {
    const row = this.#rows[this.#at++];
    return row === undefined ? { done: true, value: undefined } : { done: false, value: this.#object(row) };
  }

  toArray() {
    return [...(this as Any)];
  }

  one() {
    const rows = this.toArray();
    if (rows.length !== 1) {
      throw new Error(`Expected exactly one result from SQL query, but got ${rows.length || "no"} results.`);
    }
    return rows[0];
  }

  *raw() {
    for (let row = this.#rows[this.#at++]; row !== undefined; row = this.#rows[this.#at++]) {
      yield row.map(fromDatabase);
    }
  }

  [Symbol.iterator]() {
    return this;
  }
}

/** What `storage` is to an object. What it writes without a pause in between is stored together or not at all. */
class Storage {
  readonly #host: ObjectHost;
  readonly #kind: string;
  readonly #id: string;
  readonly #name: string | undefined;
  #db: Database | undefined;
  #isOpen = false;
  #savepoints = 0;
  ended: Error | undefined;
  readonly sql: Any;
  readonly kv: Any;

  constructor(host: ObjectHost, kind: string, id: string, name: string | undefined, opened: Database) {
    this.#host = host;
    this.#kind = kind;
    this.#id = id;
    this.#name = name;
    this.#db = opened;
    this.#db.script("CREATE TABLE IF NOT EXISTS _cf_KV (key TEXT PRIMARY KEY, value BLOB) WITHOUT ROWID");
    const run = (sql: string, ...bindings: Array<unknown>) => this.#run(sql, bindings);
    const db = this.#db;
    this.sql = {
      exec: run,
      get databaseSize() {
        return db.size;
      },
    };
    this.kv = {
      get: (key: string) => {
        const [row] = this.#run("SELECT value FROM _cf_KV WHERE key = ?", [key]).toArray();
        return row === undefined ? undefined : deserialize(new Uint8Array(row["value"]));
      },
      put: (key: string, value: unknown) =>
        void this.#run("INSERT OR REPLACE INTO _cf_KV VALUES (?, ?)", [key, new Uint8Array(serialize(value))]),
      delete: (key: string) => this.#run("DELETE FROM _cf_KV WHERE key = ?", [key]).rowsWritten > 0,
      list: (of: Any = {}) => this.#list(of),
    };
  }

  *#list({ prefix = "", start, startAfter, end, limit = -1, reverse = false }: Any) {
    const rows = this.#run(
      `SELECT key, value FROM _cf_KV WHERE substr(key, 1, ?1) = ?2 AND key >= ?3 AND (?4 IS NULL OR key > ?4)
       AND (?5 IS NULL OR key < ?5) ORDER BY key ${reverse ? "DESC" : ""} LIMIT ?6`,
      [prefix.length, prefix, start ?? "", startAfter, end, limit],
    );
    for (const { key, value } of rows as Any) {
      yield [key, deserialize(new Uint8Array(value))];
    }
  }

  #live(): Database {
    if (this.#db === undefined || this.ended !== undefined) {
      throw this.ended ?? new Error("This object has ended");
    }
    return this.#db;
  }

  #run(sql: string, bindings: Array<unknown>): Cursor {
    const db = this.#live();
    if (!this.#isOpen) {
      this.#isOpen = true;
      db.script("BEGIN");
      queueMicrotask(() => this.flush());
    }
    if (bindings.length === 0 && /;\s*\S/.test(sql)) {
      db.script(sql);
      return new Cursor([], [], 0);
    }
    const { columns, rows, changes } = db.all(sql, bindings.map(toDatabase));
    return new Cursor(columns, rows, changes);
  }

  /** Stores what was written so far, which comes before anything that others see of it. */
  flush(): void {
    if (this.#isOpen && this.#savepoints === 0 && this.#db !== undefined) {
      this.#isOpen = false;
      this.#db.script("COMMIT");
    }
  }

  /** Settles once what was written so far is safe to tell others. */
  confirmed(): Promise<void> | undefined {
    this.flush();
    const waits = [this.#db?.confirmed(), this.#host.store.confirmed()].filter((wait) => wait !== undefined);
    return waits.length === 0 ? undefined : Promise.all(waits).then(() => {});
  }

  end(why: Error): void {
    if (this.ended === undefined) {
      this.ended = why;
      if (this.#isOpen) {
        this.#db?.script("ROLLBACK");
      }
      this.#db?.close();
      this.#db = undefined;
    }
  }

  transactionSync<T>(work: () => T): T {
    this.#run("SELECT 1", []);
    const name = `s${this.#savepoints++}`;
    const db = this.#live();
    db.script(`SAVEPOINT ${name}`);
    try {
      const made = work();
      db.script(`RELEASE ${name}`);
      return made;
    } catch (error) {
      if (this.ended === undefined) {
        db.script(`ROLLBACK TO ${name}; RELEASE ${name}`);
      }
      throw error;
    } finally {
      this.#savepoints--;
    }
  }

  async transaction<T>(work: (tx: Storage) => Promise<T>): Promise<T> {
    return await work(this);
  }

  async get(key: string | Array<string>) {
    return Array.isArray(key)
      ? new Map(key.flatMap((one) => (this.kv.get(one) === undefined ? [] : [[one, this.kv.get(one)]])))
      : this.kv.get(key);
  }

  async put(key: string | Record<string, unknown>, value?: unknown) {
    for (const [name, one] of typeof key === "string" ? [[key, value] as const] : Object.entries(key)) {
      this.kv.put(name, one);
    }
  }

  async delete(key: string | Array<string>) {
    return Array.isArray(key) ? key.filter((one) => this.kv.delete(one)).length : this.kv.delete(key);
  }

  async list(of?: Any) {
    return new Map(this.#list(of ?? {}));
  }

  async deleteAll() {
    const names = this.#run("SELECT type, name FROM sqlite_schema WHERE name NOT LIKE 'sqlite_%' AND type IN ('table', 'view')", []);
    for (const { type, name } of names.toArray() as Any) {
      this.#run(name === "_cf_KV" ? "DELETE FROM _cf_KV" : `DROP ${type} IF EXISTS "${name}"`, []);
    }
    await this.deleteAlarm();
  }

  async sync() {
    await this.confirmed();
  }

  async setAlarm(at: number | Date) {
    this.#live();
    this.#host.setAlarm(this.#kind, this.#id, this.#name, Number(at));
  }

  async getAlarm() {
    this.#live();
    return this.#host.alarm(this.#kind, this.#id) ?? null;
  }

  async deleteAlarm() {
    this.#live();
    this.#host.setAlarm(this.#kind, this.#id, this.#name, undefined);
  }
}

class ObjectId {
  readonly #text: string;
  readonly name: string | undefined;
  constructor(text: string, name?: string) {
    this.#text = text;
    this.name = name;
  }
  toString() {
    return this.#text;
  }
  equals(other: unknown) {
    return String(other) === this.#text;
  }
}

type Live = {
  instance: Any;
  storage: Storage;
  ready: Promise<unknown>;
  broken: Promise<never>;
  sockets: Map<LocalSocket, Array<string>>;
};

/** Passes a value to another object: data is copied, and what has a life of its own goes as it is. */
export function pass(value: Any): Any {
  if (typeof value !== "object" || value === null) {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map(pass);
  }
  const kind = Object.getPrototypeOf(value);
  if (kind === Object.prototype || kind === null) {
    return Object.fromEntries(Object.entries(value).map(([key, one]) => [key, pass(one)]));
  }
  if (value instanceof Map) {
    return new Map([...value].map(([key, one]) => [pass(key), pass(one)]));
  }
  if (value instanceof Set) {
    return new Set([...value].map(pass));
  }
  if (value instanceof Error) {
    const copy = Object.assign(new Error(value.message), { ...value, stack: value.stack });
    copy.name = value.name;
    return copy;
  }
  return value instanceof Date || value instanceof ArrayBuffer || ArrayBuffer.isView(value)
    ? structuredClone(value)
    : value;
}

/** Runs the objects of an application, each once, by name. */
export class ObjectHost {
  readonly store: ObjectStore;
  readonly #classes = new Map<string, Class>();
  readonly #live = new Map<string, Live>();
  readonly #opening = new Map<string, Promise<Live>>();
  readonly #ringing = new Map<string, { isSetAnew: boolean }>();
  readonly #failedRings = new Map<string, number>();
  #env: unknown;
  #exports: unknown;
  #timer: NodeJS.Timeout | undefined;
  #started = false;

  constructor(store: ObjectStore) {
    this.store = store;
  }

  start(classes: Record<string, Class>, env: unknown, exports: unknown): void {
    for (const [kind, one] of Object.entries(classes)) {
      this.#classes.set(kind, one);
    }
    this.#env = env;
    this.#exports = exports;
    this.#started = true;
    this.#wake();
  }

  setAlarm(kind: string, id: string, name: string | undefined, at: number | undefined): void {
    const ring = this.#ringing.get(`${kind}:${id}`);
    if (ring !== undefined) {
      ring.isSetAnew = true;
    }
    this.store.setAlarm(kind, id, name, at);
    this.#wake();
  }

  /** When the object is to be woken next, which the alarm that rings now no longer is. */
  alarm(kind: string, id: string): number | undefined {
    return this.#ringing.get(`${kind}:${id}`)?.isSetAnew === false ? undefined : this.store.alarm(kind, id);
  }

  #wake(): void {
    if (!this.#started) {
      return;
    }
    clearTimeout(this.#timer);
    const now = Date.now();
    const { due, next = Infinity } = this.store.due(now);
    for (const { kind, id, name } of due) {
      // An object's alarm rings again only once it is done with the last one.
      if (!this.#ringing.has(`${kind}:${id}`)) {
        void this.#ring(kind, id, name);
      }
    }
    if (next !== Infinity) {
      this.#timer = setTimeout(() => this.#wake(), Math.min(2 ** 31 - 1, Math.max(0, next - now)));
    }
  }

  /** Stays stored until it was handled, so that a server that ends meanwhile rings it again. */
  async #ring(kind: string, id: string, name: string | undefined): Promise<void> {
    const key = `${kind}:${id}`;
    const ring = { isSetAnew: false };
    this.#ringing.set(key, ring);
    const retryCount = this.#failedRings.get(key) ?? 0;
    try {
      await this.#call(kind, id, name, async ({ instance }) =>
        instance.alarm?.({ retryCount, isRetry: retryCount > 0 }),
      );
      this.#failedRings.delete(key);
      if (!ring.isSetAnew) {
        this.store.setAlarm(kind, id, name, undefined);
      }
    } catch (error) {
      console.error(`The alarm of ${kind} failed`, error);
      this.#failedRings.set(key, retryCount + 1);
      if (!ring.isSetAnew) {
        // As on Cloudflare: six more tries, from two seconds on.
        this.store.setAlarm(kind, id, name, retryCount < 6 ? Date.now() + 2 ** (retryCount + 1) * 1000 : undefined);
      }
    } finally {
      this.#ringing.delete(key);
      this.#wake();
    }
  }

  #open(kind: string, id: string, name: string | undefined): Live | Promise<Live> {
    const key = `${kind}:${id}`;
    const known = this.#live.get(key) ?? this.#opening.get(key);
    if (known !== undefined) {
      return known;
    }
    const opening = this.store
      .open(kind, id)
      .then((opened) => this.#begin(kind, id, name, opened))
      .finally(() => this.#opening.delete(key));
    this.#opening.set(key, opening);
    return opening;
  }

  #begin(kind: string, id: string, name: string | undefined, opened: Database): Live {
    const key = `${kind}:${id}`;
    const Kind = this.#classes.get(kind);
    if (Kind === undefined) {
      throw new Error(`No objects of ${kind} here`);
    }
    const of = name ?? this.store.nameOf(kind, id);
    if (of !== undefined) {
      this.store.remember(kind, id, of);
    }
    const storage = new Storage(this, kind, id, of, opened);
    const { promise: broken, reject } = Promise.withResolvers<never>();
    broken.catch(() => {});
    const live: Live = { instance: undefined, storage, ready: Promise.resolve(), broken, sockets: new Map() };
    const abort = (why?: unknown) => {
      const error = why instanceof Error ? why : new Error(String(why ?? "The object was reset"));
      if (this.#live.get(key) === live) {
        this.#live.delete(key);
      }
      storage.end(error);
      for (const socket of live.sockets.keys()) {
        socket.lose();
      }
      reject(error);
    };
    const ctx = {
      id: new ObjectId(id, of),
      storage,
      exports: this.#exports,
      props: {},
      waitUntil: (work: Promise<unknown>) =>
        void Promise.resolve(work).catch((error) => console.error(`${kind} failed after its answer`, error)),
      blockConcurrencyWhile: (work: () => Promise<unknown>) => {
        const done = live.ready.then(work);
        live.ready = done;
        done.catch(abort);
        return done;
      },
      abort: (why?: unknown) => {
        abort(why);
        throw why instanceof Error ? why : new Error(String(why));
      },
      acceptWebSocket: (socket: LocalSocket, tags: Array<string> = []) => {
        live.sockets.set(socket, tags);
        const tell = (what: string, ...args: Array<unknown>) =>
          void live.ready
            .then(() => gate.run(storage, () => live.instance[what]?.(socket, ...args)))
            .catch((error: unknown) => console.error(`${kind}.${what} failed`, error));
        socket.receiveWith({
          message: (data) => tell("webSocketMessage", data),
          close: (code, reason, wasClean) => {
            live.sockets.delete(socket);
            tell("webSocketClose", code, reason, wasClean);
          },
          error: (error) => tell("webSocketError", error),
        });
      },
      getWebSockets: (tag?: string) =>
        [...live.sockets].flatMap(([socket, tags]) => (tag === undefined || tags.includes(tag) ? [socket] : [])),
      getTags: (socket: LocalSocket) => live.sockets.get(socket) ?? [],
      setWebSocketAutoResponse: () => {},
      getWebSocketAutoResponse: () => null,
    };
    this.#live.set(key, live);
    try {
      live.instance = gate.run(storage, () => new Kind(ctx, this.#env));
    } catch (error) {
      abort(error);
      throw error;
    }
    return live;
  }

  async #call<T>(kind: string, id: string, name: string | undefined, work: (live: Live) => Promise<T>): Promise<T> {
    const live = await this.#open(kind, id, name);
    const done = live.ready.then(() => gate.run(live.storage, () => work(live)));
    done.catch(() => {});
    const made = await Promise.race([done, live.broken]);
    await live.storage.confirmed();
    return made;
  }

  /** The objects of `kind`, as `exports.Kind` of a Worker. */
  kind(kind: string) {
    const idFromName = (name: string) =>
      new ObjectId(createHash("sha256").update(`${kind}\0${name}`).digest("hex"), name);
    const get = (id: ObjectId) =>
      remote(
        async (method, args) => {
          const given = args.map(pass);
          await settled();
          const answer = await this.#call(kind, String(id), id.name, async ({ instance }) => {
            if (method === "constructor" || typeof instance[method] !== "function") {
              throw new TypeError(`The RPC receiver does not implement the method "${method}".`);
            }
            return await instance[method](...(method === "fetch" ? [asRequest(given)] : given));
          }).catch((error) => {
            throw pass(error);
          });
          return pass(answer);
        },
        { id, name: id.name },
      );
    return {
      idFromName,
      idFromString: (text: string) => new ObjectId(text, this.store.nameOf(kind, text)),
      newUniqueId: () => new ObjectId(randomBytes(32).toString("hex")),
      get,
      getByName: (name: string) => get(idFromName(name)),
    };
  }
}

const asRequest = ([input, init]: Array<Any>) =>
  input instanceof Request && init === undefined ? input : new Request(input, init);

/** Something elsewhere, whose every method is a call. */
export function remote(call: (method: string, args: Array<Any>) => Promise<unknown>, own: Record<string, unknown> = {}): Any {
  return new Proxy(own, {
    get: (_, name) =>
      typeof name !== "string" || name === "then"
        ? undefined
        : name in own
          ? own[name]
          : (...args: Array<Any>) => call(name, args),
  });
}

/** The stateless part: one new instance for each call, told who it acts for by `props`. */
export function stateless(Kind: Class, env: unknown, exports: () => unknown): Any {
  const withProps = (props: unknown) => {
    const ctx = {
      props,
      get exports() {
        return exports();
      },
      waitUntil: (work: Promise<unknown>) => void Promise.resolve(work).catch((error) => console.error(error)),
      passThroughOnException: () => {},
    };
    return remote(async (method, args) => {
      await settled();
      const instance = new Kind(ctx, env);
      if (typeof instance[method] !== "function") {
        throw new TypeError(`The RPC receiver does not implement the method "${method}".`);
      }
      return await instance[method](...(method === "fetch" ? [asRequest(args)] : args.map(pass)));
    });
  };
  const plain = withProps({});
  return new Proxy(() => {}, {
    apply: (_, __, [of]) => withProps((of as Any)?.props ?? {}),
    get: (_, name) => plain[name],
  });
}
