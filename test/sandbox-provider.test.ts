import { expect, it } from "vite-plus/test";
import { Control, fake, nodeState } from "./node-worker.ts";
import { SecretStore } from "../src/secret-store.ts";
import type { SpawnAgentInput } from "../src/control.ts";
import { E2B_NO_KEY, E2B_UNSUPPORTED, isSandboxProvider } from "../src/sandbox-provider.ts";

const owner = "ada";
const env = fake<Env>({ OWNER: owner, TIME_ZONE: "UTC", PROFILE_KEY: "ab".repeat(32) });
const input = { owner, requester: owner, name: "one", task: "work", model: "test" };
const key = { type: "api_key", key: "example" } as const;

it("accepts exactly the provider names, without coercion", () => {
  expect(
    ["cloudflare", "e2b", "sailbox", "Sailbox", "E2B", "", null, ["e2b"]].filter(isSandboxProvider),
  ).toEqual(["cloudflare", "e2b", "sailbox"]);
});

it("uses only this owner's key and never exposes it in settings", () => {
  const c = new Control(nodeState("owner:bea"), env);
  c.putCredential(owner, "e2b", key);
  expect(c.sandboxProvider()).toEqual({ provider: "cloudflare", hasKey: false });
  expect(c.setSandboxProvider("e2b")).toEqual({ error: E2B_NO_KEY });
  expect(() => c.spawnAgent({ ...input, owner: "bea", sandboxProvider: "e2b" })).toThrow(
    E2B_NO_KEY,
  );
  c.putCredential("bea", "e2b", key);
  expect(c.setSandboxProvider("e2b")).toEqual({ provider: "e2b", hasKey: true });
});

it("only borrows a global E2B request key for the provider host and header", () => {
  const state = nodeState("control");
  const c = new Control(state, env);
  const secrets = new SecretStore(state.storage.sql);
  const name = "E2B_API_KEY";
  const use = { kind: "proxy" as const, hosts: ["api.e2b.dev"], header: "X-API-Key: {secret}" };
  const seed = (repo: string, how: unknown, value = "request-key") => {
    state.storage.sql.exec(
      "INSERT OR REPLACE INTO secrets (repo, name, how, value, updated_at, shared) VALUES (?, ?, ?, ?, 1, NULL)",
      repo,
      name,
      JSON.stringify(how),
      value,
    );
  };
  seed("one/two", use);
  expect(c.e2bKey()).toBeUndefined();
  seed("", { kind: "env" });
  expect(c.e2bKey()).toBeUndefined();
  seed("", { ...use, hosts: ["api.e2b.dev/sandboxes/"] });
  expect(c.e2bKey()).toBeUndefined();
  seed("", { ...use, header: "Authorization: Bearer {secret}" });
  expect(c.e2bKey()).toBeUndefined();
  seed("", use);
  expect(c.e2bKey()).toBe("request-key");
  // Migrating moves the key into the platform credential store and removes the sandbox request secret.
  expect(secrets.globalSecret("E2B_API_KEY")).toBeUndefined();
  expect(c.sandboxProvider()).toEqual({ provider: "cloudflare", hasKey: true });
  c.putCredential(owner, "e2b", key);
  expect(c.e2bKey()).toBe(key.key);
});

it("pins the choice across a restart, request and Pi session replays, default changes and key removal", () => {
  const state = nodeState("control");
  let c = new Control(state, env);
  const old = c.spawnAgent(input).record;
  expect(old.sandboxProvider).toBe("cloudflare");
  state.storage.sql.exec("UPDATE agents SET sandbox_provider = NULL WHERE id = ?", old.id);
  c.putCredential(owner, "e2b", key);
  expect(c.spawnAgent({ ...input, sandboxProvider: "e2b" }).record.sandboxProvider).toBe("e2b");
  c.setSandboxProvider("e2b");
  c = new Control(state, env);
  expect(c.defaultSandboxProvider()).toBe("e2b");
  expect(c.spawnAgent({ ...input, id: old.id }).record.sandboxProvider).toBeUndefined();
  const request = { ...input, requestId: "once", network: "off" } as const;
  const first = c.spawnAgent(request).record;
  expect(first.sandboxProvider).toBe("e2b");
  expect(c.spawnAgent({ ...input, sandboxProvider: "cloudflare" }).record.sandboxProvider).toBe(
    "cloudflare",
  );
  c.deleteCredential(owner, "e2b");
  expect(c.sandboxProvider()).toEqual({ provider: "e2b", hasKey: false });
  expect(c.spawnAgent(input).record.sandboxProvider).toBe("cloudflare");
  c.setSandboxProvider("cloudflare");
  c = new Control(state, env);
  for (const replay of [request, { ...input, id: first.id }]) {
    expect(c.spawnAgent({ ...replay, sandboxProvider: "e2b" })).toMatchObject({
      created: false,
      record: { id: first.id, sandboxProvider: "e2b" },
    });
  }
});

const incompatible: Array<Partial<SpawnAgentInput>> = [
  { profile: { id: "abc", name: "mine" } },
  { network: "on" },
  { network: "runner:mac" },
  { model: "antigravity/pro" },
  { target: "runner:mac" },
];
it.each(incompatible)("rejects explicit E2B but allows implicit fallback for %j", (options) => {
  const state = nodeState("control");
  const c = new Control(state, env);
  if (options.profile) {
    state.storage.kv.put("profile:mine", options.profile);
  }
  c.putCredential(owner, "e2b", key);
  c.setSandboxProvider("e2b");
  const start = { ...input, ...options, requestId: "once" };
  expect(() => c.spawnAgent({ ...start, sandboxProvider: "e2b" })).toThrow(E2B_UNSUPPORTED);
  const fallback = c.spawnAgent(start);
  expect(fallback.created).toBe(true);
  expect(fallback.record.sandboxProvider).toBe(options.target ? undefined : "cloudflare");
});

it("pins proxied egress only on new E2B agents and preserves domain lists", () => {
  const state = nodeState("control");
  const c = new Control(state, env);
  c.putCredential(owner, "e2b", key);
  const args = {
    ...input,
    sandboxProvider: "e2b",
    repo: "one/two",
    allowedDomains: ["github.com"],
    requestId: "proxy",
  } satisfies SpawnAgentInput;
  const first = c.spawnAgent(args).record;
  expect(c.spawnAgent(args).record).toMatchObject({
    sandboxEgress: "proxy",
    sandboxProvider: "e2b",
    repo: "one/two",
    allowedDomains: ["github.com"],
  });
  state.storage.sql.exec("UPDATE agents SET sandbox_egress=NULL WHERE id=?", first.id);
  expect(c.spawnAgent(args).record.sandboxEgress).toBeUndefined();
});
