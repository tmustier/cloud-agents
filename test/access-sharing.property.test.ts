import { expect, it, vi } from "vite-plus/test";
import type { AgentRecord } from "../src/protocol.ts";
import type { Sharing } from "../src/sharing.ts";
import { Agent, Control, Directory, fake, temporaryState, objects, worker } from "./node-worker.ts";
import { fc } from "./property.ts";

const env = fake<Env>({
  OWNER: "ada",
  TIME_ZONE: "UTC",
  API_TOKEN: "bootstrap",
  PORTAL_DOMAIN: "",
});
const sharing = fc.constantFrom("private", "view", "prompt");
const optional = fc.option(sharing, { nil: undefined });

const request = (method: string, path: string, body?: unknown, token = env.API_TOKEN) =>
  worker.fetch(
    new Request(new URL(path, "https://agents.example"), {
      method,
      headers: { authorization: `Bearer ${token}` },
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
    env,
    fake<ExecutionContext>({}),
  );

function setup(states: DisposableStack) {
  vi.clearAllMocks();
  const own = states.use(temporaryState("control"));
  const other = states.use(temporaryState("owner:bob"));
  const directory = new Directory(states.use(temporaryState("directory")), env);
  directory.upsertUser({ owner: "bob" });
  const ada = new Control(own, env);
  ada.putCredential("ada", "anthropic", { type: "api_key", key: "test" });
  let bob = new Control(other, env);
  const start = vi.fn(() => ({ operationId: "task" }));
  const deliver = vi.fn(() => ({ operationId: "prompt", accepted: true }));
  objects.Directory.getByName.mockReturnValue(directory);
  objects.Control.getByName.mockImplementation((name) => {
    if (name !== "control" && name !== "owner:bob") {
      throw new Error(`Unknown account: ${name}`);
    }
    return name === "control" ? ada : bob;
  });
  objects.Agent.getByName.mockReturnValue(fake<Agent>({ start, deliver, transcript: () => [] }));
  return {
    ada,
    own,
    directory,
    start,
    deliver,
    get bob() {
      return bob;
    },
    restart: () => {
      bob = new Control(other, env);
    },
  };
}

const idle = (owner: string, id: string) =>
  ({
    owner,
    requester: owner,
    id,
    name: id,
    task: "check",
    model: "test",
    status: "idle",
  }) as const;

it("a new child needs its own parent's registration, even for an admin; a retry needs only the child", async () => {
  await fc.assert(
    fc.asyncProperty(sharing, sharing, fc.boolean(), async (mine, theirs, archived) => {
      using states = new DisposableStack();
      const { own, ada, bob, directory, start } = setup(states);
      directory.addSharer("bob");
      const foreign = bob.spawnAgent({ ...idle("bob", "foreign"), sharing: theirs }).record;
      const parent = ada.spawnAgent({ ...idle("ada", "mine"), sharing: mine }).record;
      if (archived) {
        ada.archiveAgentTree("ada", parent.id);
        bob.archiveAgentTree("bob", foreign.id);
      }
      const child = (parentId: string) =>
        request("POST", "/agents", {
          parentId,
          requestId: "retry",
          task: "check",
          sharing: theirs,
        });
      for (const id of [foreign.id, "missing"]) {
        expect((await child(id)).status).toBe(404);
        expect(start).not.toHaveBeenCalled();
        expect(ada.listAgents("ada", true)).toHaveLength(1);
      }
      const made = await child(parent.id);
      expect(made.status).toBe(201);
      const record = await made.json<AgentRecord>();
      expect(record.sharing ?? "private").toBe(mine);
      expect(record.parentId).toBe(parent.id);
      own.storage.sql.exec("DELETE FROM agents WHERE id = ?", parent.id);
      const replay = await child(parent.id);
      expect(replay.status).toBe(200);
      expect(await replay.json()).toMatchObject({ id: record.id });
      expect(new Control(own, env).listAgents("ada")).toMatchObject([{ id: record.id }]);
    }),
    {
      numRuns: 8,
      examples: [
        ["prompt", "private", true],
        ["private", "prompt", false],
      ],
    },
  );
});

it("opening or adopting a Pi session never turns a workspace share into a machine or session of one's own", async () => {
  using states = new DisposableStack();
  const { directory, ada, bob } = setup(states);
  const key = directory.createToken("bob", "device");
  if (!key) {
    throw new Error("No owner token");
  }
  directory.addSharer("bob");
  await fc.assert(
    fc.asyncProperty(
      fc.uuid(),
      fc.uuid(),
      sharing,
      fc.boolean(),
      fc.constantFrom("connect", "machine"),
      async (id, session, level, adopt, use) => {
        using state = temporaryState(id);
        const { record } = bob.spawnAgent({ ...idle("bob", id), sharing: level });
        state.storage.kv.put("record", record);
        state.storage.kv.put("piSession", true);
        const agent = new Agent(state, env);
        const socket = vi
          .spyOn(agent, "fetch")
          .mockResolvedValue(new Response(null, { status: 204 }));
        objects.Agent.getByName.mockImplementation((name) => {
          expect(name).toBe(id);
          return agent;
        });
        const url = new URL(`/sessions/${adopt ? session : id}/${use}`, "https://agents.example");
        if (adopt) {
          url.searchParams.set("agent", id);
        }
        if (use === "machine") {
          url.searchParams.set("token", session.replaceAll("-", ""));
        }
        const open = (token: string) =>
          worker.fetch(
            new Request(url, {
              headers: { authorization: `Bearer ${token}`, upgrade: "websocket" },
            }),
            env,
            fake<ExecutionContext>({}),
          );
        expect((await open(env.API_TOKEN)).status).toBe(404);
        expect(ada.listAgents("ada", true)).toEqual([]);
        expect(socket).not.toHaveBeenCalled();
        expect((await open(key.token)).status).toBe(204);
        expect(socket).toHaveBeenCalledOnce();
        socket.mockRestore();
      },
    ),
    { numRuns: 32 },
  );
});

it("an invalid explicit share does not silently publish a new agent under the workspace default", async () => {
  using states = new DisposableStack();
  const { directory, ada, start } = setup(states);
  directory.setDefaultSharing("prompt");
  await fc.assert(
    fc.asyncProperty(
      fc
        .jsonValue()
        .filter((value) => value !== "prompt" && value !== "view" && value !== "private"),
      async (invalid) => {
        const answer = await request("POST", "/agents", { task: "check", sharing: invalid });
        expect(answer.status).toBe(400);
        if (typeof invalid !== "string" || invalid.trim() === "") {
          const parent = await request("POST", "/agents", { task: "check", parentId: invalid });
          expect(parent.status).toBe(400);
        }
        expect(start).not.toHaveBeenCalled();
        expect(ada.listAgents("ada", true)).toEqual([]);
      },
    ),
  );
});

type Project = { id: string; sharing: Sharing | undefined };
type AgentView = { id: string; project: Project | undefined; sharing: Sharing; archived: boolean };
const change = fc.record({
  action: fc.constantFrom(
    "share",
    "move",
    "archive",
    "restore",
    "new child",
    "new root",
    "project sharing",
    "remove project",
    "workspace",
  ),
  target: fc.nat(12),
  level: sharing,
  usual: fc.boolean(),
  restart: fc.constantFrom(false, false, true),
  disabled: fc.boolean(),
});

type Page = {
  cursor: string;
  agents: Array<AgentRecord>;
  delta?: boolean;
  replaceShared?: boolean;
  removed?: Array<string>;
};
const show = (agent: AgentView) => ({
  id: agent.id,
  project: agent.project?.id,
  sharing: agent.sharing,
  archived: agent.archived,
});
const byId = (a: { id: string }, b: { id: string }) => a.id.localeCompare(b.id);

it("each family keeps the right project, sharing and archive state in the registry, deltas and direct requests", async () => {
  await fc.assert(
    fc.asyncProperty(
      optional,
      sharing,
      fc.array(change, { minLength: 1, maxLength: 10 }),
      async (projectLevel, initial, changes) => {
        using states = new DisposableStack();
        const space = setup(states);
        const { directory } = space;
        directory.addSharer("bob");
        directory.setDefaultSharing(initial);
        let workspace: Sharing = initial;
        const create = (level: Sharing | undefined): Project => {
          const added = space.bob.addProject({ name: "Trip", ...(level && { sharing: level }) });
          if ("error" in added) {
            throw new Error(added.error);
          }
          return { id: added.id, sharing: level };
        };
        let project = create(projectLevel);
        const agents: Array<AgentView> = [];
        const make = (id: string, parent?: AgentView, explicit?: Sharing) => {
          space.bob.spawnAgent({
            ...idle("bob", id),
            workspaceSharing: directory.defaultSharing(),
            ...(parent ? { parentId: parent.id } : { project: project.id }),
            ...(explicit && { sharing: explicit }),
          });
          const row = {
            id,
            project: parent ? parent.project : project,
            sharing: parent?.sharing ?? explicit ?? project.sharing ?? workspace,
            archived: false,
          };
          agents.push(row);
          return row;
        };
        const top = make("A");
        make("ABC", make("AB", top));
        make("AD", top);
        make("Z");
        const seen = new Map<string, Sharing>();
        let cursor = "";
        for (const [index, step] of changes.entries()) {
          const { action, level, usual } = step;
          const target = agents[step.target % agents.length];
          if (!target) {
            throw new Error("No agent");
          }
          const key = directory.createToken("bob", "device");
          if (!key) {
            throw new Error("No owner token");
          }
          const write = async (method: string, path: string, body?: unknown) => {
            const response = await request(method, path, body, key.token);
            expect(response.status, action).toBe(200);
          };
          switch (action) {
            case "project sharing":
              await write("PUT", `/projects/${project.id}`, { sharing: usual ? null : level });
              project.sharing = usual ? undefined : level;
              for (const agent of agents) {
                if (!usual && agent.project === project) {
                  agent.sharing = level;
                }
              }
              break;
            case "remove project":
              await write("DELETE", `/projects/${project.id}`);
              for (const agent of agents) {
                agent.project = undefined;
              }
              project = create(usual ? undefined : level);
              break;
            case "workspace":
              expect((await request("PUT", "/workspace", { sharing: level })).status).toBe(200);
              workspace = level;
              break;
            case "new child":
              make(target.id + index, target, level);
              break;
            case "new root":
              make(String(index), undefined, usual ? undefined : level);
              break;
            case "move":
              await write("POST", `/agents/${target.id}/project`, {
                project: usual ? null : project.id,
              });
              for (const agent of agents) {
                if (agent.id[0] === target.id[0]) {
                  agent.project = usual ? undefined : project;
                  agent.sharing = agent.project?.sharing ?? workspace;
                }
              }
              break;
            default:
              await write(
                "POST",
                `/agents/${target.id}/${action === "share" ? "sharing" : action}`,
                { sharing: level },
              );
              for (const agent of agents) {
                if (agent.id.startsWith(target.id)) {
                  if (action === "share") {
                    agent.sharing = level;
                  } else {
                    agent.archived = action === "archive";
                  }
                }
              }
          }
          if (step.restart) {
            space.restart();
          }
          if (step.disabled) {
            directory.disableUser("bob");
          }
          const actual = space.bob.listAgents("bob", true).map((row) => ({
            id: row.id,
            project: row.project?.id,
            sharing: row.sharing ?? "private",
            archived: row.archivedAt !== undefined,
          }));
          expect(actual.sort(byId)).toEqual(agents.map(show).sort(byId));
          const page = await (
            await request("GET", `/list?since=${encodeURIComponent(cursor)}`)
          ).json<Page>();
          cursor = page.cursor;
          if (!page.delta || page.replaceShared) {
            seen.clear();
          }
          for (const id of page.removed ?? []) {
            seen.delete(id);
          }
          for (const row of page.agents) {
            expect(row).not.toHaveProperty("project");
            expect(row.owner).toBe("bob");
            if (!row.access) {
              throw new Error("Missing member access");
            }
            seen.set(row.id, row.access);
          }
          const expected = new Map<string, Sharing>();
          for (const agent of agents) {
            if (!step.disabled && !agent.archived && agent.sharing !== "private") {
              expected.set(agent.id, agent.sharing);
            }
          }
          expect(seen).toEqual(expected);
          const visible = !step.disabled && target.sharing !== "private";
          const prompt = visible && target.sharing === "prompt";
          const path = `/agents/${target.id}`;
          const read = await request("GET", `${path}/transcript`);
          expect(read.status).toBe(visible ? 200 : 404);
          space.deliver.mockClear();
          const sent = await request("POST", `${path}/messages`, { text: "hello" });
          expect(sent.status).toBe(!visible ? 404 : prompt ? 200 : 403);
          expect(space.deliver).toHaveBeenCalledTimes(prompt ? 1 : 0);
          expect((await request("POST", `${path}/sharing`, { sharing: "prompt" })).status).toBe(
            visible ? 403 : 404,
          );
          directory.upsertUser({ owner: "bob" });
        }
      },
    ),
    { numRuns: 20 },
  );
});
