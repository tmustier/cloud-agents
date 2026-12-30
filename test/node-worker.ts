import { DatabaseSync } from "node:sqlite";
import type { Sessions } from "../src/sessions-db.ts";
import type { PiHarnessOptions } from "agents/harness/pi";
import { vi } from "vite-plus/test";
import { nodeSql } from "./node-sql.ts";
import worker, { Agent, Control, Directory, Egress, Speech, Runner } from "../src/index.ts";

export { worker, Agent, Control, Directory, Egress, Speech, Runner };

const objects = vi.hoisted(() => ({
  Speech: { getByName: vi.fn<(name: string) => Speech>() },
  Runner: { getByName: vi.fn<(name: string) => Runner>() },
  Agent: { getByName: vi.fn<(name: string) => Agent>() },
  Control: { getByName: vi.fn<(name: string) => Control>() },
  Sessions: { getByName: vi.fn<(name: string) => Sessions>() },
  Egress: vi.fn<() => Egress>(),
  Directory: { getByName: vi.fn<(name: string) => Directory>() },
}));
export { objects };

const Entry = vi.hoisted(
  () =>
    class {
      constructor(
        readonly ctx: unknown,
        readonly env: unknown,
      ) {}
    },
);

vi.mock("cloudflare:workers", () => ({
  DurableObject: Entry,
  WorkerEntrypoint: Entry,
  exports: objects,
  waitUntil() {},
}));
vi.mock("cloudflare:sockets", () => ({ connect: () => undefined }));
vi.mock("agents", () => ({ DurableObjectOAuthClientProvider: class {} }));
vi.mock("agents/mcp/client", () => ({
  MCPClientManager: class {
    configureOAuthCallback() {}
    async waitForConnections() {}
  },
}));
vi.mock("agents/harness/pi", () => ({
  PiHarness: class {
    constructor(readonly options: PiHarnessOptions) {}
    pi = vi.fn(async () => ({ inspect: async () => ({ tasks: [] }) }));
    signal = vi.fn();
  },
}));
vi.mock("agents/lifecycle", () => ({
  Lifecycle: {
    install: () => ({
      use() {
        return this;
      },
      async start() {},
    }),
  },
  LifecycleCapability: class {
    lifecycle = { jobs: { get: () => undefined, push: async () => {} } };
  },
}));

export function fake<T>(parts: unknown): T {
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- stands in for the parts of the platform used by the test.
  return parts as T;
}

/** Reuse the state with a new instance to reopen an object with its own SQLite and KV. No alarms or RPC transport. */
export function nodeState(name: string, sql = nodeSql()): DurableObjectState {
  const kv = new Map<string, unknown>();
  return fake<DurableObjectState>({
    id: { name },
    container: {},
    exports: {},
    waitUntil() {},
    blockConcurrencyWhile: (work: () => Promise<void>) => work(),
    storage: {
      kv: {
        get: kv.get.bind(kv),
        put: kv.set.bind(kv),
        delete: kv.delete.bind(kv),
        list: ({ prefix = "" } = {}) => Array.from(kv).filter(([key]) => key.startsWith(prefix)),
      },
      get: async (key: string) => kv.get(key),
      put: async (key: string, value: unknown) => {
        kv.set(key, value);
      },
      delete: async (key: string) => kv.delete(key),
      sql,
      transactionSync: (work: () => void) => work(),
    },
  });
}

/** A state for `using` inside a generated case; leaving it closes the SQLite database. */
export function temporaryState(name: string) {
  const database = new DatabaseSync(":memory:");
  return Object.assign(nodeState(name, nodeSql(database)), {
    [Symbol.dispose]() {
      database.close();
    },
  });
}

/** Fresh Control objects and KV over the same empty schema, one generated case at a time. */
export function controlCases(name: string, env: Env) {
  const database = new DatabaseSync(":memory:");
  const sql = nodeSql(database);
  const open = () => {
    const state = nodeState(name, sql);
    return { state, control: new Control(state, env) };
  };
  open();
  database.exec("SAVEPOINT empty");
  return {
    fresh() {
      database.exec("ROLLBACK TO empty");
      return open();
    },
    [Symbol.dispose]() {
      database.close();
    },
  };
}
