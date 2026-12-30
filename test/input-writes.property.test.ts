import { beforeEach, expect, it, vi } from "vite-plus/test";
import type { RegisteredRunnerResult } from "../src/control.ts";
import { api, env } from "./input-request.ts";
import type { MessageEnvelope } from "../src/protocol.ts";
import { Agent, Control, Directory, fake, nodeState, objects } from "./node-worker.ts";
import { fc } from "./property.ts";

let state: DurableObjectState;
let control: Control;
let directory: Directory;

beforeEach(() => {
  state = nodeState("control");
  control = new Control(state, env);
  directory = new Directory(nodeState("directory"), env);
  objects.Directory.getByName.mockReturnValue(directory);
  objects.Control.getByName.mockReturnValue(control);
});

const words = fc.string({ unit: "grapheme", maxLength: 12 });
const wrong = fc.oneof(
  fc.constant(null),
  fc.integer(),
  fc.boolean(),
  fc.array(fc.jsonValue(), { maxLength: 2 }),
  fc.record({ id: words }),
);
const rawId = fc.oneof(
  words,
  fc.constantFrom("_", "A".repeat(32), "a".repeat(33), "null", "__proto__"),
  fc.nat(10).map((n) => ` Box-${n}.a_B `),
);

it("an invalid runner registration or revocation never changes another runner", async () => {
  await fc.assert(
    fc.asyncProperty(fc.oneof(rawId, wrong), async (id) => {
      fc.pre(
        typeof id !== "string" || !/^[a-z0-9][a-z0-9._-]{0,31}$/.test(id.trim().toLowerCase()),
      );
      const response = await api("POST", "/runners", JSON.stringify({ id }));
      expect(response.status).toBe(400);
      const remove = await api("DELETE", `/runners/r${encodeURIComponent(JSON.stringify(id))}`);
      expect([400, 404]).toContain(remove.status);
      expect(await remove.json()).toMatchObject({ error: expect.stringMatching(/\S/) });
      expect(control.listRunners(env.OWNER)).toEqual([]);
      expect(objects.Runner.getByName).not.toHaveBeenCalled();
    }),
  );
});

it("one spelling of a runner id works for registration, connection and revocation", async () => {
  const disconnect = vi.fn(async () => {});
  objects.Runner.getByName.mockReturnValue(
    fake({
      disconnect,
      fetch: (request: Request) =>
        Response.json({
          id: request.headers.get("x-runner-id"),
          owner: request.headers.get("x-runner-owner"),
          auth: request.headers.get("authorization"),
        }),
    }),
  );
  await fc.assert(
    fc.asyncProperty(fc.nat(30), fc.boolean(), words, async (n, mixed, name) => {
      disconnect.mockClear();
      const id = ` ${mixed ? "Test" : "test"}-${n}.aux_1 `;
      const added = await api("POST", "/runners", JSON.stringify({ id, name }));
      expect(added.status).toBe(201);
      const { runner, token } = await added.json<RegisteredRunnerResult>();
      expect(runner.id).toBe(id.trim().toLowerCase());
      const connect = () =>
        api("GET", `/runners/${encodeURIComponent(id)}/connect`, undefined, {
          upgrade: "websocket",
          authorization: `Bearer ${token}`,
        });
      expect(await (await connect()).json()).toEqual({
        id: runner.id,
        owner: runner.owner,
        auth: null,
      });
      const removed = await api("DELETE", `/runners/${encodeURIComponent(id)}`);
      expect(removed.status).toBe(200);
      expect((await connect()).status).toBe(401);
      expect(control.getRunner(env.OWNER, runner.id)?.revokedAt).toBeDefined();
      expect(disconnect).toHaveBeenCalledTimes(1);
    }),
  );
});

it("an unknown connector or unusable bearer key leaves the sign-in in progress untouched", async () => {
  const connect = vi.spyOn(control.connectors, "connect").mockResolvedValue({ state: "ready" });
  const previous = "https://previous.example";
  const kv = state.storage.kv;
  kv.put("origin", previous);
  kv.put("connectorReturn:monaco", previous);
  kv.put("connectorAsked:monaco", { agentId: "one" });
  await fc.assert(
    fc.asyncProperty(
      fc.boolean(),
      words,
      fc.oneof(wrong, fc.constantFrom("", " ", "bad\r\nkey", "😀", undefined)),
      async (known, id, key) => {
        const service = known ? "monaco" : `unknown-${encodeURIComponent(id)}`;
        const response = await api(
          "POST",
          `/connectors/${service}`,
          JSON.stringify({ key, returns: true }),
        );
        expect([400, 404]).toContain(response.status);
        expect(await response.json()).toMatchObject({ error: expect.stringMatching(/\S/) });
        expect(kv.get("origin")).toBe(previous);
        expect(kv.get("connectorReturn:monaco")).toBe(previous);
        expect(kv.get("connectorAsked:monaco")).toEqual({ agentId: "one" });
        expect(connect).not.toHaveBeenCalled();
        expect(control.credentialInfo(env.OWNER)).toEqual([]);
      },
    ),
  );
  expect((await api("POST", "/connectors/monaco", JSON.stringify({ key: "saved" }))).ok).toBe(true);
  expect((await api("POST", "/connectors/monaco")).ok).toBe(true);
  expect(connect.mock.calls.map(([, key]) => key)).toEqual(["saved", "saved"]);
});

function withFiles() {
  const { record } = control.spawnAgent({
    id: "one",
    owner: env.OWNER,
    requester: env.OWNER,
    task: "Task",
    name: "One",
    model: "test",
    sharing: "view",
  });
  for (const id of ["file", "second"] as const) {
    control.registerFile({
      id,
      name: `${id}.txt`,
      contentType: "text/plain",
      owner: env.OWNER,
      requester: env.OWNER,
      agentId: "",
      r2Key: id,
      size: 1,
      createdAt: 10,
    });
  }
  return record;
}

it("a malformed file list never sends a partial message, starts an agent or claims an upload", async () => {
  withFiles();
  const sent = vi.fn(() => ({ operationId: "one", accepted: true }));
  objects.Agent.getByName.mockReturnValue(fake({ start: sent, deliver: sent }));
  const badFiles = fc.oneof(
    wrong.filter((value) => !Array.isArray(value)),
    fc.tuple(fc.constant("file"), wrong, fc.constant("second")),
    fc.constant(["file", "missing"]),
  );
  await fc.assert(
    fc.asyncProperty(badFiles, fc.boolean(), async (files, page) => {
      for (const path of ["/agents/one/messages", "/agents", "/said"]) {
        const response = await api(
          "POST",
          `${page ? "/api" : ""}${path}`,
          JSON.stringify({ task: "Task", key: "key", text: "Message", files }),
        );
        expect(response.status, path).toBe(400);
        expect(sent).not.toHaveBeenCalled();
        expect(control.listAgents(env.OWNER, false)).toHaveLength(1);
        expect(control.saying("key")).toBeUndefined();
        expect(control.getFile(env.OWNER, "file")?.targetAgentId).toBeUndefined();
      }
    }),
  );
});

it("a closed question or outdated suggestion cannot publish its uploads to readers of the chat", async () => {
  const record = withFiles();
  const chat = nodeState(record.id);
  chat.storage.kv.put("record", record);
  objects.Agent.getByName.mockReturnValue(new Agent(chat, env));
  await fc.assert(
    fc.asyncProperty(
      fc.uuid(),
      fc.boolean(),
      fc.integer({ min: 1, max: 10_000 }),
      async (id, answer, entry) => {
        const request = answer
          ? { answers: [{ id, text: "Answer" }] }
          : { text: "Suggested", suggestedFor: entry };
        const response = await api(
          "POST",
          "/api/agents/one/messages",
          JSON.stringify({ ...request, id, files: ["file"] }),
        );
        expect(response.status).toBe(409);
        expect(control.agentFile(env.OWNER, "one", "file")).toBeUndefined();
      },
    ),
  );
});

it("the files on a page message are delivered in order and only published when accepted", async () => {
  withFiles();
  await fc.assert(
    fc.asyncProperty(
      fc.array(fc.constantFrom("file", "second"), { minLength: 1, maxLength: 6 }),
      fc.boolean(),
      words,
      async (files, accepted, text) => {
        state.storage.sql.exec("UPDATE files SET target_agent_id = NULL");
        const deliver = vi.fn((message: MessageEnvelope) => ({
          operationId: message.id,
          accepted,
        }));
        objects.Agent.getByName.mockReturnValue(fake({ deliver }));
        const response = await api(
          "POST",
          "/api/agents/one/messages",
          JSON.stringify({ id: "message", text, files, steer: true }),
        );
        expect(await response.json()).toEqual({ operationId: "message", accepted });
        const [message] = deliver.mock.calls[0] ?? [];
        expect(message).toMatchObject({ text, steer: true });
        expect(message?.files?.map((file) => file.id)).toEqual(files);
        for (const id of ["file", "second"] as const) {
          expect(control.agentFile(env.OWNER, "one", id) !== undefined).toBe(
            accepted && files.includes(id),
          );
        }
      },
    ),
  );
});

it("a refused project edit never drops its repository or adds its owner to the shared list", async () => {
  const project = control.addProject({ name: "Trip", repo: "team/trip" });
  if ("error" in project) {
    throw new Error(project.error);
  }
  await fc.assert(
    fc.asyncProperty(
      fc.constantFrom("bad repo", "bad name", "too long", "unknown", "duplicate"),
      wrong.filter((value) => value !== null),
      fc.constantFrom("view", "prompt"),
      async (kind, bad, sharing) => {
        const path =
          kind === "duplicate"
            ? "/projects"
            : `/projects/${kind === "unknown" ? "bad" : project.id}`;
        const edit =
          kind === "bad repo"
            ? { repo: bad }
            : kind === "bad name"
              ? { name: bad }
              : kind === "too long"
                ? { name: "x".repeat(61) }
                : { name: "Trip" };
        const response = await api(
          kind === "duplicate" ? "POST" : "PUT",
          path,
          JSON.stringify({ ...edit, sharing }),
        );
        expect(response.status).toBe(kind === "unknown" ? 404 : 400);
        expect(directory.sharers("bob")).toEqual([]);
        expect(control.project(project.id)).toEqual(project);
      },
    ),
  );
});
