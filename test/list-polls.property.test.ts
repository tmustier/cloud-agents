import { expect, it, vi } from "vite-plus/test";
import type { AgentRow } from "../clients/pi-roam/shared/agent-row.ts";
import { updateRows } from "../clients/pi-roam/shared/list-update.ts";
import type { ListUpdate } from "../clients/pi-roam/shared/list-update.ts";
import {
  Control,
  controlCases,
  Directory,
  fake,
  temporaryState,
  objects,
  worker,
} from "./node-worker.ts";
import { fc } from "./property.ts";

const env = fake<Env>({
  OWNER: "ada",
  TIME_ZONE: "UTC",
  API_TOKEN: "token",
  DOMAIN: "",
  PORTAL_DOMAIN: "",
});
const get = async (compact: boolean, cursor?: string) => {
  const url = new URL("https://worker.test/list");
  if (compact) {
    url.searchParams.set("tasks", "preview");
  }
  if (cursor !== undefined) {
    url.searchParams.set("since", cursor);
  }
  const response = await worker.fetch(
    new Request(url, { headers: { authorization: `Bearer ${env.API_TOKEN}` } }),
    env,
    fake<ExecutionContext>({}),
  );
  expect(response.status).toBe(200);
  return response.json<ListUpdate<AgentRow> & { cursor: string }>();
};

const poll = fc.record({
  writes: fc.array(
    fc.record({
      owner: fc.constantFrom("ada", "bea", "cal"),
      row: fc.nat(4),
      tick: fc.boolean(),
      change: fc.constantFrom("view", "prompt", "private", "pin", "rename"),
    }),
    { minLength: 1, maxLength: 6 },
  ),
  earlier: fc.nat(),
  restart: fc.boolean(),
  disable: fc.option(fc.constantFrom("bea", "cal"), { freq: 5 }),
});

it("replays any earlier /list poll in full-list order, even with tied starts and changing sharers", async () => {
  using databases = new DisposableStack();
  const stores = ["ada", "bea", "cal"].map((owner) => ({
    owner,
    cases: databases.use(controlCases(owner === env.OWNER ? "control" : `owner:${owner}`, env)),
  }));
  await fc.assert(
    fc.asyncProperty(
      fc.boolean(),
      fc.array(poll, { minLength: 1, maxLength: 4 }),
      async (compact, updates) => {
        let at = Date.UTC(2026, 11, 1);
        const clock = vi.spyOn(Date, "now").mockImplementation(() => at);
        try {
          using directoryState = temporaryState("directory");
          const directory = new Directory(directoryState, env);
          const accounts = stores.map(({ owner, cases }) => ({ owner, ...cases.fresh() }));
          objects.Control.getByName.mockImplementation((name) => {
            const one = accounts.find(({ state }) => state.id.name === name);
            if (one === undefined) {
              throw new Error(`Unknown account ${name}`);
            }
            return one.control;
          });
          objects.Directory.getByName.mockReturnValue(directory);
          for (const { owner } of accounts.slice(1)) {
            directory.upsertUser({ owner });
            directory.addSharer(owner);
          }
          const history = [await get(compact)];
          const created = new Set<string>();
          for (const { writes, earlier, restart, disable } of updates) {
            for (const { owner, row, tick, change } of writes) {
              at += Number(tick);
              const control = accounts.find((one) => one.owner === owner)?.control;
              if (control === undefined) {
                throw new Error(`No Control for ${owner}`);
              }
              const id = `${owner}-${row}`;
              if (!created.has(id)) {
                control.spawnAgent({
                  id,
                  owner,
                  requester: owner,
                  name: id,
                  task: "read ".repeat(80),
                  model: "test",
                  status: "idle",
                  workspaceSharing: "view",
                });
                created.add(id);
              }
              if (change === "pin") {
                control.pinAgent(owner, id, true);
              } else if (change === "rename") {
                control.nameAgent(owner, id, "new", "a different task");
              } else {
                control.shareAgentTree(owner, id, change);
              }
            }
            if (disable !== null) {
              directory.disableUser(disable);
            }
            if (restart) {
              for (const one of accounts) {
                one.control = new Control(one.state, env);
              }
            }
            const before = history[earlier % history.length];
            if (before === undefined) {
              throw new Error("No poll to replay");
            }
            const delta = await get(compact, before.cursor);
            const snapshot = await get(compact);
            expect(delta.cursor).toBe(snapshot.cursor);
            const next = updateRows(before.agents, delta);
            expect(next.map(({ id }) => id)).toEqual(snapshot.agents.map(({ id }) => id));
            expect(next).toEqual(snapshot.agents);
            expect(updateRows(next, delta)).toEqual(next);
            history.push(snapshot);
          }
        } finally {
          objects.Directory.getByName.mockReset();
          objects.Control.getByName.mockReset();
          clock.mockRestore();
        }
      },
    ),
  );
});
