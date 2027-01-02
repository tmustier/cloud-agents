import { AsyncLocalStorage } from "node:async_hooks";
import { createHash, randomBytes } from "node:crypto";
import { deserialize, serialize } from "node:v8";
import { type Call, NotThere } from "./calls.ts";
import { gate, settled, waiting } from "./gate.ts";
import { HeldBy, Lost, type Peer } from "./logged.ts";
import type { Database, Value, Wakes } from "./ports.ts";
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
  readonly #wake: (at: number | undefined) => void;
  #db: Database | undefined;
  #isOpen = false;
  #savepoints = 0;
  #isQuiet = false;
  ended: Error | undefined;
  /** What it waits for, which keeps it from resting. */
  busy = 0;
  /** When it last had work: a call, a message, an alarm, or an answer it waited for. Its own timers aren't work. */
  active = Date.now();
  /** Set while its alarm rings, when the alarm counts as gone unless it is set anew. */
  ring: { isSetAnew: boolean } | undefined;
  /** Its timers, which end with it: an object at rest holds nothing, and what a timer would call is no longer there. */
  readonly timers = { pending: new Set<NodeJS.Timeout>(), limits: new Set<NodeJS.Timeout>() };
  readonly sql: Any;
  readonly kv: Any;

  /** `wake` tells the server when the object is to be woken, which is stored here. */
  constructor(opened: Database, wake: (at: number | undefined) => void) {
    this.#wake = wake;
    this.#db = opened;
    this.#db.script(`CREATE TABLE IF NOT EXISTS _cf_KV (key TEXT PRIMARY KEY, value BLOB) WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS _host (key TEXT PRIMARY KEY, value) WITHOUT ROWID;`);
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

  /** Counts as waiting for something until the answer is called. */
  hold(): () => void {
    this.busy++;
    this.active = Date.now();
    let isHeld = true;
    return () => {
      if (isHeld) {
        isHeld = false;
        this.busy--;
        this.active = Date.now();
      }
    };
  }

  /** Gives back what was kept to answer faster, once nothing has asked for a while. */
  quiet(): void {
    if (!this.#isQuiet && this.ended === undefined && this.#savepoints === 0) {
      this.#isQuiet = true;
      this.flush();
      this.#db?.quiet?.();
    }
  }

  /**
   * What is written without a pause in between is stored together, and so is what follows before the program next
   * waits for the world: nobody is told of any of it before `confirmed`, which stores it first. What only reads needs
   * nothing around it.
   */
  #begin(db: Database): void {
    if (!this.#isOpen) {
      this.#isOpen = true;
      db.script("BEGIN");
      setImmediate(() => this.flush());
    }
  }

  #run(sql: string, bindings: Array<unknown>): Cursor {
    const db = this.#live();
    this.#isQuiet = false;
    if (!READS.test(sql)) {
      this.#begin(db);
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
    return this.#db?.confirmed();
  }

  end(why: Error): void {
    if (this.ended === undefined) {
      this.ended = why;
      if (this.#isOpen) {
        this.#db?.script("ROLLBACK");
      }
      this.#db?.close();
      this.#db = undefined;
      for (const timer of [...this.timers.pending, ...this.timers.limits]) {
        plain.clearTimeout(timer);
      }
      this.timers.pending.clear();
      this.timers.limits.clear();
    }
  }

  transactionSync<T>(work: () => T): T {
    const db = this.#live();
    this.#begin(db);
    const name = `s${this.#savepoints++}`;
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

  /** When it is to be woken, as stored. */
  get alarmAt(): number | undefined {
    const [row] = this.#run("SELECT value FROM _host WHERE key = 'alarm'", []).toArray();
    return row?.["value"] ?? undefined;
  }

  setAlarmAt(at: number | undefined): void {
    this.#live();
    this.#wake(at);
    this.#run(at === undefined ? "DELETE FROM _host WHERE key = 'alarm'" : "INSERT OR REPLACE INTO _host VALUES ('alarm', ?)", at === undefined ? [] : [at]);
  }

  async setAlarm(at: number | Date) {
    if (this.ring !== undefined) {
      this.ring.isSetAnew = true;
    }
    this.setAlarmAt(Number(at));
  }

  async getAlarm() {
    return this.ring?.isSetAnew === false ? null : (this.alarmAt ?? null);
  }

  async deleteAlarm() {
    if (this.ring !== undefined) {
      this.ring.isSetAnew = true;
    }
    this.setAlarmAt(undefined);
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
  kind: string;
  id: string;
  name: string | undefined;
  instance: Any;
  storage: Storage;
  db: Database & { claimed?: number; release?(): Promise<void> };
  ready: Promise<unknown>;
  broken: Promise<never>;
  sockets: Map<LocalSocket, Array<string>>;
  failedRings: number;
  ringing?: Promise<void> | undefined;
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

/** The object whose `blockConcurrencyWhile` the running code is part of. */
const blocking = new AsyncLocalStorage<object>();
/** With `HOST_SLOW_MS`, calls that took longer are logged with where the time went. */
const SLOW_MS = Number(process.env["HOST_SLOW_MS"] ?? 0);
const READS = /^\s*(SELECT|PRAGMA)\b/i;
const RING = "\0ring";
/** Answers what it was sent, to measure what a call between servers costs by itself. */
export const ECHO = "\0echo";
// As on Cloudflare: ten seconds after the last thing that happened to it, or seventy while a timer of its own is set.
const REST_MS = Number(process.env["HOST_REST_MS"] ?? 10_000);
const REST_WITH_TIMERS_MS = 7 * REST_MS;
const SWEEP_MS = Math.max(50, REST_MS / 4);
// agent-default (not a user rule): 2027-01-02
const WAKE_AGAIN_MS = 2000;

/** Keeps `storage` from resting until `stream` was read or dropped. */
function held(stream: ReadableStream<Uint8Array>, storage: Storage): ReadableStream<Uint8Array> {
  const release = storage.hold();
  const reader = stream.getReader();
  return new ReadableStream({
    pull: async (to) => {
      try {
        const { done, value } = await reader.read();
        storage.active = Date.now();
        if (done) {
          release();
          to.close();
        } else {
          to.enqueue(value);
        }
      } catch (error) {
        release();
        to.error(error);
      }
    },
    cancel: (why) => {
      release();
      return reader.cancel(why);
    },
  });
}

/** The other servers of the setup, for a server that is one of several. */
export interface Others {
  readonly self: Peer;
  /** Whom to ask for an object that isn't live here. Nothing: this server opens it. */
  askFor(key: string): Promise<Peer | undefined>;
  /** `peer` didn't have it or didn't answer. */
  wasWrong(key: string, peer: Peer, isUnreachable: boolean): void;
  /** `peer` has it, as the object's own log says. */
  isOn(key: string, peer: Peer): void;
  /** This server no longer has it. */
  lost(key: string): void;
  call(peer: Peer, call: Call): Promise<Any>;
  took(key: string, at: number): void;
  freed(key: string, at: number): void;
}

export type Objects = {
  /** Takes the object, or fails with `HeldBy` when a server that is there has it. `lost` says that another took it since. */
  open(name: string, lost: (why: Error) => void): Promise<Database & { claimed?: number; release?(): Promise<void> }>;
  wakes: Wakes;
  others?: Others;
  /** Set by the host, for whoever changes the list of those to wake besides it. */
  woken?: () => void;
};

/** Runs the objects of an application, each once, by name: here, or on the server that has it. */
export class ObjectHost {
  readonly #objects: Objects;
  readonly #classes = new Map<string, Class>();
  readonly #live = new Map<string, Live>();
  readonly #opening = new Map<string, Promise<Live>>();
  readonly #waking = new Set<string>();
  /** When the objects that are live here are to be woken. Their own storage has it; the list only says that they are here. */
  readonly #alarms = new Map<string, { kind: string; id: string; name: string | undefined; at: number }>();
  #alarmTimer: NodeJS.Timeout | undefined;
  #alarmAt = Infinity;
  #env: unknown;
  #exports: unknown;
  #timer: NodeJS.Timeout | undefined;
  #started = false;

  constructor(objects: Objects) {
    this.#objects = objects;
  }

  get live(): number {
    return this.#live.size;
  }

  /** No object here waits for anything. */
  get isQuiet(): boolean {
    for (const { storage } of this.#live.values()) {
      if (storage.busy > 0) {
        return false;
      }
    }
    return true;
  }

  /** What keeps each live object from resting. */
  get held(): Array<string> {
    return [...this.#live].map(([key, { storage, sockets, ringing }]) => `${key.slice(0, key.indexOf("/") + 7)} waits=${storage.busy} timers=${storage.timers.pending.size} sockets=${sockets.size} rings=${ringing !== undefined} idle=${Date.now() - storage.active}ms`);
  }

  start(classes: Record<string, Class>, env: unknown, exports: unknown): void {
    for (const [kind, one] of Object.entries(classes)) {
      this.#classes.set(kind, one);
    }
    this.#env = env;
    this.#exports = exports;
    this.#started = true;
    this.#objects.woken = () => this.wake();
    this.wake();
    setInterval(() => this.#rest(), SWEEP_MS).unref();
  }

  /** Looks at the list of those to wake, after it changed. */
  wake(): void {
    if (!this.#started) {
      return;
    }
    clearTimeout(this.#timer);
    const now = Date.now();
    const { due, next = Infinity } = this.#objects.wakes.due(now);
    for (const one of due) {
      if (!this.#waking.has(`${one.kind}/${one.id}`)) {
        void this.#wakeOne(one.kind, one.id, one.name);
      }
    }
    if (next !== Infinity) {
      this.#timer = setTimeout(() => this.wake(), Math.min(2 ** 31 - 1, Math.max(0, next - now)));
    }
  }

  #setAlarm(kind: string, id: string, name: string | undefined, at: number | undefined): void {
    const key = `${kind}/${id}`;
    if (at === undefined) {
      this.#alarms.delete(key);
    } else {
      this.#alarms.set(key, { kind, id, name, at });
      if (at < this.#alarmAt) {
        this.#arm(at);
      }
    }
  }

  #arm(at: number): void {
    plain.clearTimeout(this.#alarmTimer);
    this.#alarmAt = at;
    this.#alarmTimer = plain.setTimeout(() => this.#wakeLive(), Math.min(2 ** 31 - 1, Math.max(0, at - Date.now())));
  }

  #wakeLive(): void {
    const now = Date.now();
    let next = Infinity;
    for (const [key, { kind, id, name, at }] of this.#alarms) {
      if (at > now) {
        next = Math.min(next, at);
      } else if (!this.#waking.has(key)) {
        void this.#wakeOne(kind, id, name);
      }
    }
    this.#alarmAt = Infinity;
    if (next !== Infinity) {
      this.#arm(next);
    }
  }

  /** Has the object ring wherever it lives. Its entry here stays until that worked, so that a server that ends meanwhile leaves it to the next. */
  async #wakeOne(kind: string, id: string, name: string | undefined): Promise<void> {
    const key = `${kind}/${id}`;
    const { wakes, others } = this.#objects;
    this.#waking.add(key);
    try {
      const rang: string | undefined = await gate.exit(() => this.#route(kind, id, name, RING, []));
      if (rang !== others?.self.id && others !== undefined) {
        // The server that has it lists it from now on.
        wakes.set(kind, id, name, undefined);
      }
    } catch (error) {
      console.error(`${kind} could not be woken`, error);
      wakes.set(kind, id, name, Date.now() + WAKE_AGAIN_MS);
    } finally {
      this.#waking.delete(key);
      this.wake();
      this.#wakeLive();
    }
  }

  /** Rings the alarm of an object here if it is due, and leaves this server's list as the object has it. */
  async #ring(kind: string, id: string, name: string | undefined, live: Live): Promise<string | undefined> {
    const { storage } = live;
    const at = storage.alarmAt;
    if (live.ringing === undefined && at !== undefined && at <= Date.now()) {
      const ring = { isSetAnew: false };
      storage.ring = ring;
      const retryCount = live.failedRings;
      live.ringing = (async () => {
        try {
          await live.instance.alarm?.({ retryCount, isRetry: retryCount > 0 });
          live.failedRings = 0;
          if (!ring.isSetAnew) {
            storage.setAlarmAt(undefined);
          }
        } catch (error) {
          console.error(`The alarm of ${kind} failed`, error);
          live.failedRings = retryCount + 1;
          if (!ring.isSetAnew && storage.ended === undefined) {
            // As on Cloudflare: six more tries, from two seconds on.
            storage.setAlarmAt(retryCount < 6 ? Date.now() + 2 ** (retryCount + 1) * 1000 : undefined);
          }
        } finally {
          storage.ring = undefined;
          live.ringing = undefined;
        }
      })();
    }
    // An object's alarm rings again only once it is done with the last one.
    await live.ringing;
    return this.#objects.others?.self.id;
  }

  /** Closes the objects that wait for nothing and that nobody called for a while. Their storage is all of them. */
  #rest(): void {
    const now = Date.now();
    for (const [key, live] of this.#live) {
      const { storage } = live;
      const isIdle = () => storage.busy === 0 && live.sockets.size === 0 && live.ringing === undefined && this.#live.get(key) === live;
      if (storage.busy === 0 && now - storage.active >= SWEEP_MS) {
        storage.quiet();
      }
      if (isIdle() && now - storage.active >= (storage.timers.pending.size > 0 ? REST_WITH_TIMERS_MS : REST_MS)) {
        const since = storage.active;
        void Promise.resolve(storage.confirmed())
          .catch(() => {})
          .then(() => {
            if (isIdle() && storage.active === since && storage.ended === undefined) {
              this.#live.delete(key);
              // From here on the list wakes it. Until that is stored it still says that it is live here.
              this.#alarms.delete(key);
              this.#objects.wakes.set(live.kind, live.id, live.name, storage.alarmAt);
              this.wake();
              const { claimed } = live.db;
              void Promise.resolve(live.db.release?.()).then(() => {
                storage.end(new Error("The object was at rest"));
                if (claimed !== undefined) {
                  this.#objects.others?.freed(key, claimed);
                }
              });
            }
          });
      }
    }
  }

  #open(kind: string, id: string, name: string | undefined): Live | Promise<Live> {
    const key = `${kind}/${id}`;
    const known = this.#live.get(key) ?? this.#opening.get(key);
    if (known !== undefined) {
      return known;
    }
    let lost: (why: Error) => void = () => {};
    const opening = this.#objects
      .open(key, (why) => {
        this.#objects.others?.lost(key);
        lost(why);
      })
      .then((opened) => {
        const live = this.#begin(kind, id, name, opened, (abort) => void (lost = abort));
        if (opened.claimed !== undefined) {
          this.#objects.others?.took(key, opened.claimed);
        }
        return live;
      })
      .finally(() => this.#opening.delete(key));
    this.#opening.set(key, opening);
    return opening;
  }

  #begin(kind: string, id: string, name: string | undefined, opened: Database, onLost: (abort: (why: Error) => void) => void): Live {
    const key = `${kind}/${id}`;
    const Kind = this.#classes.get(kind);
    if (Kind === undefined) {
      throw new Error(`No objects of ${kind} here`);
    }
    const { wakes } = this.#objects;
    // The list says that it is here before anything of it is stored, or an alarm it sets could die with this server.
    wakes.hold(kind, id, name);
    const listed = wakes.confirmed();
    if (listed !== undefined) {
      opened.after?.(listed);
    }
    const storage = new Storage(opened, (at) => this.#setAlarm(kind, id, name, at));
    const { promise: broken, reject } = Promise.withResolvers<never>();
    broken.catch(() => {});
    const live: Live = { kind, id, name, instance: undefined, storage, db: opened, ready: Promise.resolve(), broken, sockets: new Map(), failedRings: 0 };
    const abort = (why?: unknown) => {
      const error = why instanceof Error ? why : new Error(String(why ?? "The object was reset"));
      if (this.#live.get(key) === live) {
        this.#live.delete(key);
        // Whoever took it lists it now; otherwise this server still wakes it, from the list.
        wakes.set(kind, id, name, error instanceof Lost ? undefined : this.#alarms.get(key)?.at);
        this.#alarms.delete(key);
        this.wake();
      }
      storage.end(error);
      for (const socket of live.sockets.keys()) {
        socket.lose();
      }
      reject(error);
    };
    onLost(abort);
    const ctx = {
      id: new ObjectId(id, name),
      storage,
      exports: this.#exports,
      props: {},
      waitUntil: (work: Promise<unknown>) => {
        const release = storage.hold();
        void Promise.resolve(work)
          .catch((error) => console.error(`${kind} failed after its answer`, error))
          .finally(release);
      },
      blockConcurrencyWhile: (work: () => Promise<unknown>) => {
        if (blocking.getStore() === live) {
          // Called from work that blocks already, as Cloudflare allows: it runs as part of that.
          return work();
        }
        const release = storage.hold();
        const done = live.ready.then(() => blocking.run(live, work));
        live.ready = done;
        done.catch(abort).finally(release);
        return done;
      },
      abort: (why?: unknown) => {
        abort(why);
        throw why instanceof Error ? why : new Error(String(why));
      },
      acceptWebSocket: (socket: LocalSocket, tags: Array<string> = []) => {
        live.sockets.set(socket, tags);
        const tell = (what: string, ...args: Array<unknown>) => {
          const release = storage.hold();
          void live.ready
            .then(() => gate.run(storage, () => live.instance[what]?.(socket, ...args)))
            .catch((error: unknown) => console.error(`${kind}.${what} failed`, error))
            .finally(release);
        };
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
      this.#setAlarm(kind, id, name, storage.alarmAt);
    } catch (error) {
      abort(error);
      throw error;
    }
    return live;
  }

  /** Makes a call on the object here. */
  async #call(kind: string, id: string, name: string | undefined, method: string, args: Array<Any>): Promise<Any> {
    const from = performance.now();
    const live = await this.#open(kind, id, name);
    const opened = performance.now();
    let began = opened;
    const { storage } = live;
    const release = storage.hold();
    try {
      const done = live.ready.then(() =>
        gate.run(storage, async () => {
          began = performance.now();
          if (method === RING) {
            return await this.#ring(kind, id, name, live);
          }
          if (method === "constructor" || typeof live.instance[method] !== "function") {
            throw new TypeError(`The RPC receiver does not implement the method "${method}".`);
          }
          return await live.instance[method](...(method === "fetch" ? [asRequest(args)] : args));
        }),
      );
      done.catch(() => {});
      const made = await Promise.race([done, live.broken]);
      const ran = performance.now();
      await storage.confirmed();
      if (SLOW_MS > 0 && performance.now() - from > SLOW_MS) {
        const ms = [opened - from, began - opened, ran - began, performance.now() - ran].map(Math.round);
        console.error(`slow ${kind}/${id.slice(0, 8)} ${method === RING ? "wake-up" : method}: opened in ${ms[0]} ms, its turn after ${ms[1]}, ran ${ms[2]}, stored in ${ms[3]}`);
      }
      if (made instanceof ReadableStream) {
        return held(made, storage);
      }
      if (made instanceof Response && made.body !== null && (made as Any).webSocket == null) {
        const kept = new Response(held(made.body, storage), made);
        return kept;
      }
      return made;
    } finally {
      release();
    }
  }

  /** Makes a call on the object wherever it lives. */
  async #route(kind: string, id: string, name: string | undefined, method: string, args: Array<Any>): Promise<Any> {
    const key = `${kind}/${id}`;
    const { others } = this.#objects;
    for (let tries = 0; ; tries++) {
      const ask = others === undefined || this.#live.has(key) || this.#opening.has(key) ? undefined : await others.askFor(key);
      try {
        return ask === undefined || others === undefined
          ? await this.#call(kind, id, name, method, args)
          : await others.call(ask, { kind, id, ...(name !== undefined && { name }), method, args });
      } catch (error) {
        // agent-default (not a user rule): 2027-01-02
        if (tries < 20 && error instanceof NotThere && ask !== undefined) {
          others?.wasWrong(key, ask, error.isUnreachable);
          if (error.holder !== undefined) {
            others?.isOn(key, error.holder);
          }
        } else if (tries < 20 && error instanceof HeldBy) {
          others?.isOn(key, error.peer);
        } else if (!(tries < 20 && error instanceof Lost && error.isFresh)) {
          throw error;
        }
      }
    }
  }

  /** A call from another server. An object that isn't live here is opened, unless its log says that a server that is there has it. */
  async serve({ kind, id, name, method, args }: Call): Promise<Any> {
    if (method === ECHO) {
      return args;
    }
    try {
      return await this.#call(kind, id, name, method, args);
    } catch (error) {
      throw error instanceof HeldBy ? new NotThere(false, error.peer) : error;
    }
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
          const answer = await waiting(gate.exit(() => this.#route(kind, String(id), id.name, method, given))).catch((error) => {
            throw pass(error);
          });
          return pass(answer);
        },
        { id, name: id.name },
      );
    return {
      idFromName,
      idFromString: (text: string) => new ObjectId(text),
      newUniqueId: () => new ObjectId(randomBytes(32).toString("hex")),
      get,
      getByName: (name: string) => get(idFromName(name)),
    };
  }
}

const plain = { fetch: globalThis.fetch, setTimeout: globalThis.setTimeout, clearTimeout: globalThis.clearTimeout, setInterval: globalThis.setInterval };
const owners = new WeakMap<object, Storage>();
// An object that waits for an answer from outside isn't at rest, and its timers are its own.
globalThis.fetch = ((...of: Parameters<typeof fetch>) => waiting(plain.fetch(...of))) as typeof fetch;
const timed = (set: typeof setTimeout | typeof setInterval, isOnce: boolean) =>
  Object.assign((work: Any, ms?: number, ...args: Array<Any>) => {
    const storage = gate.getStore();
    if (!(storage instanceof Storage) || typeof work !== "function") {
      return set(work, ms, ...args);
    }
    if (storage.ended !== undefined) {
      // What is left of an object that ended sets no more timers, or they would keep it for good.
      const never = set(() => {}, 0);
      plain.clearTimeout(never);
      return never;
    }
    const timer: NodeJS.Timeout = set(() => {
      if (isOnce) {
        storage.timers.pending.delete(timer);
      }
      work(...args);
    }, ms);
    storage.timers.pending.add(timer);
    owners.set(timer, storage);
    return timer;
  }, set);
globalThis.setTimeout = timed(plain.setTimeout, true) as typeof setTimeout;
globalThis.setInterval = timed(plain.setInterval, false) as typeof setInterval;
// A limit on how long something may take is the object's own too, but nothing it waits for.
AbortSignal.timeout = (ms: number) => {
  const storage = gate.getStore();
  const limit = new AbortController();
  const timer = plain.setTimeout(() => {
    if (storage instanceof Storage) {
      storage.timers.limits.delete(timer);
    }
    limit.abort(new DOMException("The operation was aborted due to timeout", "TimeoutError"));
  }, ms);
  timer.unref();
  if (storage instanceof Storage) {
    storage.timers.limits.add(timer);
  }
  return limit.signal;
};
globalThis.clearTimeout = ((timer: Any) => {
  if (typeof timer === "object" && timer !== null) {
    owners.get(timer)?.timers.pending.delete(timer);
  }
  plain.clearTimeout(timer);
}) as typeof clearTimeout;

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
