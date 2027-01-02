import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context";
import { createModels } from "@earendil-works/pi-ai";
import { fauxAssistantMessage, fauxProvider } from "@earendil-works/pi-ai/providers/faux";
import { createRegistry, MemoryStorage } from "@earendil-works/pi-durable";
import type {
  Conversation,
  HarnessOptions,
  StorageWrite,
  UserInput,
} from "@earendil-works/pi-durable";
import type { PiHarnessOptions, PiSubmitOptions } from "agents/harness/pi";
import { Agent, fake, temporaryState, objects } from "./node-worker.ts";
import type { Control } from "./node-worker.ts";
import { NO_PROVIDERS } from "../src/own-providers.ts";
import type { AgentRecord } from "../src/protocol.ts";

export type Commits = Array<ReadonlyArray<StorageWrite>>;
type Setup = (
  control: Control,
  registry: ReturnType<typeof createRegistry>,
  kv: SyncKvStorage,
  agent: Agent,
) => void;

export const record: AgentRecord = {
  owner: "aria",
  id: "kid",
  requester: "aria",
  task: "Review",
  name: "Fern",
  model: "faux/faux",
  pendingApprovals: 0,
  createdAt: 100,
  updatedAt: 100,
  status: "running",
  sandbox: false,
  usageInput: 0,
  usageOutput: 0,
  usageCost: 0,
};

function storedAgent() {
  const state = temporaryState(record.id);
  state.storage.kv.put("record", record);
  return state;
}

/** A fresh Agent and its Pi factory over any complete prefix of the previous Pi storage commits. A refusal parks a run on a fixed clock. */
export async function restore(commits: Commits, state = storedAgent(), setup?: Setup) {
  const storage = new MemoryStorage();
  for (const batch of commits) {
    storage.prepareCommit(batch).apply();
  }
  const commit = storage.commit.bind(storage);
  storage.commit = async (batches, receive, ctx) => {
    const result = await commit(batches, receive, ctx);
    commits.push(...batches.slice(0, result.stored));
    return result;
  };
  const faux = fauxProvider({ provider: "faux", models: [{ id: "faux" }] });
  const models = createModels();
  models.setProvider(faux.provider);
  faux.setResponses(
    Array.from({ length: 2 }, () =>
      fauxAssistantMessage("", { stopReason: "error", errorMessage: "429 rate limit" }),
    ),
  );
  const sleep = Promise.withResolvers<void>();
  const registry = createRegistry();
  const options: HarnessOptions = {
    models,
    registry,
    settings: {
      steeringMode: "all",
      retry: { enabled: true, maxRetries: 2, baseDelayMs: 60_000 },
    },
    now: () => 1000,
    onWake: ({ active, at }) => {
      if (!active && at !== undefined) {
        sleep.resolve();
      }
    },
  };
  const agent = new Agent(state, fake<Env>({ OWNER: "aria", PORTAL_DOMAIN: "" }));
  const control = fake<Control>({
    noteAsked: async () => {},
    reportAgentState: async () => [],
    connectorCatalog: async () => [],
    connectorProblems: async () => [],
    connectorList: async () => [],
    ownProviders: async () => NO_PROVIDERS,
    getFile: async () => undefined,
    restoreAgents: async () => {},
    overtakeApprovals: async () => [],
  });
  setup?.(control, registry, state.storage.kv, agent);
  objects.Control.getByName.mockClear().mockReturnValue(control);
  const {
    options: { harness: open },
  } = fake<{ options: PiHarnessOptions }>(agent.harness);
  const pi = await open({
    context,
    storage: fake(storage),
    onWake: () => {},
    instrument: () => options,
  });
  const model = faux.getModel();
  const root = await pi.root(context, {
    agent: { model: { provider: model.provider, modelId: model.id } },
  });
  const session = {
    entries: (query: Parameters<Conversation["entries"]>[0], limit: number) =>
      root.entries(query, limit, undefined, context),
    continue: async ({ operationId }: { operationId: string }) =>
      root.submit({ type: "continue", requestId: operationId }, context),
  };
  Object.assign(agent.harness, {
    pi: async () => pi,
    session: () => session,
    root: async () => root,
    submit: async (
      content: UserInput,
      { operationId = crypto.randomUUID(), ...options }: PiSubmitOptions,
    ) => {
      const accepted = !(await storage.submissionByRequest(root.id, operationId, context));
      await root.submit({ type: "input", content, requestId: operationId, ...options }, context);
      return { accepted, operationId };
    },
    pending: async () =>
      (await pi.inspect(context)).submissions.map(({ requestId }) => ({ operationId: requestId })),
    abort: async () => root.abort(context),
  });
  async function close() {
    try {
      await pi.close(context);
    } finally {
      state[Symbol.dispose]();
    }
  }
  return { agent, state, storage, pi, root, asleep: sleep.promise, faux, setup, close };
}

/** Cuts after each Pi batch or independent Agent write, never inside a synchronous transaction. */
export function cuts(
  commits: Commits,
  { state, storage, setup }: Awaited<ReturnType<typeof restore>>,
) {
  const { kv, sql } = state.storage;
  const put = kv.put.bind(kv);
  const remove = kv.delete.bind(kv);
  const exec = sql.exec.bind(sql);
  const transaction = state.storage.transactionSync.bind(state.storage);
  const commit = storage.commit.bind(storage);
  const [table] = exec<{ sql: string }>(
    "SELECT sql FROM sqlite_schema WHERE name = 'pending_replies'",
  );
  if (!table) {
    throw new Error("Missing replies table");
  }
  const history: Array<{ after: string; open: () => ReturnType<typeof restore> }> = [];
  let inside = false;
  const capture = (after: string, through = commits.length) => {
    if (inside) {
      return;
    }
    const values = structuredClone(Array.from(kv.list({ prefix: "" })));
    const rows = exec("SELECT * FROM pending_replies").toArray();
    history.push({
      after,
      open: () => {
        const fresh = temporaryState(record.id);
        for (const [key, value] of values) {
          fresh.storage.kv.put(key, value);
        }
        fresh.storage.sql.exec(table.sql);
        for (const row of rows) {
          fresh.storage.sql.exec(
            `INSERT INTO pending_replies VALUES (${Object.keys(row)
              .map(() => "?")
              .join(",")})`,
            ...Object.values(row),
          );
        }
        return restore(commits.slice(0, through), fresh, setup);
      },
    });
  };
  Object.assign(kv, {
    put: (key: string, value: unknown) => {
      put(key, value);
      capture(`setting ${key}`);
    },
    delete: (key: string) => {
      const removed = remove(key);
      if (removed) {
        capture(`deleting ${key}`);
      }
      return removed;
    },
  });
  Object.assign(sql, {
    exec(query: string, ...values: Array<SqlStorageValue>) {
      const rows = exec(query, ...values);
      if (rows.rowsWritten > 0) {
        capture(query.split("\n")[0] ?? query);
      }
      return rows;
    },
  });
  Object.assign(state.storage, {
    transactionSync: <T>(work: () => T) => {
      const was = inside;
      inside = true;
      try {
        return transaction(work);
      } finally {
        inside = was;
        capture("Agent transaction");
      }
    },
  });
  storage.commit = async (batches, receive, ctx) => {
    const before = commits.length;
    const result = await commit(batches, receive, ctx);
    for (let index = 1; index <= result.stored; index++) {
      capture(`Pi commit ${before + index}`, before + index);
    }
    return result;
  };
  return history;
}
