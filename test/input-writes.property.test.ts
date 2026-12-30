import { beforeEach, expect, it, vi } from "vite-plus/test";
import type { RegisteredRunnerResult } from "../src/control.ts";
import { api, env } from "./input-request.ts";
import { Control, Directory, fake, nodeState, objects } from "./node-worker.ts";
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
