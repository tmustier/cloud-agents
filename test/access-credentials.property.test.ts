import { afterEach, expect, it, vi } from "vite-plus/test";
import { api, env } from "./input-request.ts";
import { Control, Directory, Egress, fake, nodeState, objects } from "./node-worker.ts";
import { fc } from "./property.ts";

const guard = () => {
  const log = vi.spyOn(console, "log").mockImplementation(() => {});
  const errors = vi.spyOn(console, "error").mockImplementation(() => {});
  const directory = new Directory(nodeState("directory"), env);
  directory.upsertUser({ owner: "bob" });
  const key = directory.createToken("bob", "local");
  if (!key) {
    throw new Error("No member token");
  }
  const ada = new Control(nodeState("control"), env);
  const bob = new Control(nodeState("owner:bob"), env);
  objects.Directory.getByName.mockReturnValue(directory);
  objects.Control.getByName.mockImplementation((name) => {
    if (name === "control") {
      return ada;
    }
    if (name === "owner:bob") {
      return bob;
    }
    throw new Error(`Unknown owner: ${name}`);
  });
  const clean = () => {
    expect(objects.Agent.getByName).not.toHaveBeenCalled();
    expect(log.mock.calls).toEqual([]);
    expect(errors.mock.calls).toEqual([]);
  };
  return { headers: { authorization: `Bearer ${key.token}` }, ada, bob, clean };
};

afterEach(() => {
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

const value = fc.stringMatching(/^[a-zA-Z0-9]{1,16}$/).map((suffix) => `SAMPLE-${suffix}`);

it("refuses malformed key and secret writes without quoting the submitted value in an error or log", async () => {
  const { headers, ada, bob, clean } = guard();
  await fc.assert(
    fc.asyncProperty(
      value,
      fc.boolean(),
      fc.constantFrom("unquoted", "plain", "incomplete", "bad card"),
      async (secret, member, kind) => {
        for (const [path, field] of [
          ["/secrets/KEY", "value"],
          ["/credentials/example", "key"],
        ] as const) {
          const body =
            kind === "unquoted"
              ? `{"${field}":${secret}}`
              : kind === "plain"
                ? secret
                : kind === "incomplete"
                  ? `{"${field}":"${secret}"`
                  : JSON.stringify({ value: secret, use: { kind: "typed", form: "card" } });
          const answer = await api("PUT", path, body, member ? headers : undefined);
          expect(answer.status).toBe(400);
          expect(await answer.text()).not.toContain("SAMPLE-");
          clean();
        }
      },
    ),
  );
  expect(ada.secrets()).toEqual([]);
  expect(ada.credentialInfo("ada")).toEqual([]);
  expect(bob.secrets()).toEqual([]);
  expect(bob.credentialInfo("bob")).toEqual([]);
});

it("a broken hand-off from a page is a refusal, not a parser exception with the secret in it", async () => {
  const { clean } = guard();
  const egress = new Egress(
    fake({ props: { target: "sandbox", owner: "ada", agentId: "one" }, waitUntil() {} }),
    env,
  );
  await fc.assert(
    fc.asyncProperty(value, fc.boolean(), async (secret, cut) => {
      const answer = await egress.fetch(
        new Request("https://environment.cloud-agents.internal/kept/demo", {
          method: "POST",
          body: cut ? `{"secret":"${secret}"` : `{"secret":${secret}}`,
        }),
      );
      expect(answer.status).toBe(400);
      expect(await answer.text()).not.toContain("SAMPLE-");
      clean();
    }),
  );
});

it("keeps a provider's values with their owner: saves and lists return only matching public summaries", async () => {
  const { headers, ada, bob, clean } = guard();
  const by = [
    { owner: "ada", control: ada, headers: undefined },
    { owner: "bob", control: bob, headers },
  ];
  await fc.assert(
    fc.asyncProperty(
      value,
      fc.boolean(),
      fc.boolean(),
      fc.nat(),
      async (secret, first, oauth, expires) => {
        const records = new Map<string, unknown>();
        for (const who of first ? by : by.toReversed()) {
          const own = `${secret}-${who.owner}`;
          const data =
            (who.owner === "ada") === oauth
              ? {
                  type: "oauth",
                  access: own,
                  refresh: `${own}-refresh`,
                  expires,
                  extra: { token: own },
                }
              : { type: "api_key", key: own, env: { REGION: own } };
          const saved = await api("PUT", "/credentials/example", JSON.stringify(data), who.headers);
          expect(saved.status).toBe(200);
          const summary = {
            provider: "example",
            type: data.type,
            updatedAt: expect.any(Number),
            ...(data.type === "oauth" && { expires }),
          };
          const response = await saved.json<{ credential: unknown }>();
          expect(response).toEqual({ ok: true, credential: summary });
          expect(who.control.secret(who.owner, "example")).toBe(own);
          records.set(who.owner, response.credential);
        }
        for (const who of by) {
          const list = await api("GET", "/credentials", undefined, who.headers);
          expect(await list.json()).toEqual([records.get(who.owner)]);
          const removed = await api("DELETE", "/credentials/example", undefined, who.headers);
          expect(await removed.json()).toEqual({ ok: true });
          expect(who.control.credentialInfo(who.owner)).toEqual([]);
        }
        clean();
      },
    ),
  );
});
