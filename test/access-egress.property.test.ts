import { DatabaseSync } from "node:sqlite";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { isDomainAllowed, resolveChildAllowedDomains } from "../src/egress-policy.ts";
import type { EgressLogEntry } from "../src/egress-policy.ts";
import { SecretStore } from "../src/secret-store.ts";
import { answerSecrets } from "../src/secrets-api.ts";
import {
  parseSecretUse,
  secretExports,
  secretHeaders,
  secretHosts,
  secretsText,
} from "../src/secrets.ts";
import type { SecretChange } from "../src/secrets.ts";
import { Egress, fake, objects } from "./node-worker.ts";
import { nodeSql } from "./node-sql.ts";
import { fc } from "./property.ts";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  objects.Control.getByName.mockReset();
});

const label = fc.stringMatching(/^[a-z][a-z0-9]{0,8}$/);
const domains = fc.option(
  fc.subarray([
    "*",
    "*.test",
    "shop.test",
    "*.shop.test",
    "api.shop.test",
    "*.api.shop.test",
    "other.test",
  ]),
  { nil: undefined },
);

it("accepts exactly the child policies that keep every destination within the parent policy", async () => {
  await fc.assert(
    fc.property(domains, domains, label, (parent, child, leaf) => {
      const probes = [
        "shop.test",
        "api.shop.test",
        "other.test",
        `probe-${leaf}.invalid`,
        `probe-${leaf}.test`,
        `probe-${leaf}.shop.test`,
        `${leaf}.api.shop.test`,
      ];
      const requested = child ?? parent;
      const subset = probes.every(
        (host) => !isDomainAllowed(host, requested) || isDomainAllowed(host, parent),
      );
      const resolve = () =>
        resolveChildAllowedDomains(
          parent,
          child?.map((p) => `${p.toUpperCase()}.`),
        );
      if (subset) {
        expect(resolve()).toEqual(requested);
      } else {
        expect(resolve).toThrow(/not permitted/);
      }
    }),
  );
});

const repos = ["ada/store", "ada/site", "ada/tools"];
const sharing = fc.subarray(repos, { minLength: 1 });
const use = fc.constantFrom(
  { kind: "env" },
  { kind: "typed", form: "text" },
  { kind: "proxy", hosts: ["api.example.test"] },
);

it("shares, moves and removes project overrides without changing global values or disclosing them in metadata", async () => {
  await fc.assert(
    fc.asyncProperty(
      sharing,
      sharing,
      fc.subarray(repos),
      use,
      label,
      async (initial, moved, removed, how, suffix) => {
        const db = new DatabaseSync(":memory:");
        try {
          const sql = nodeSql(db);
          const store = new SecretStore(fake(sql));
          sql.exec("CREATE TABLE agents (id TEXT PRIMARY KEY, repo TEXT, checkout_failed INTEGER)");
          for (const repo of repos) {
            sql.exec("INSERT INTO agents VALUES (?, ?, 0)", repo, repo.toUpperCase());
          }
          sql.exec(
            "INSERT INTO agents VALUES ('failed', ?, 1), ('empty', NULL, 0)",
            initial[0] ?? null,
          );
          const control: Parameters<typeof answerSecrets>[2] = fake({
            saveSecret: async (change: SecretChange) => ({ secret: store.set(change) }),
            takeSecret: async (name: string, scope?: Array<string>) => store.remove(name, scope),
            secrets: async () => store.all(),
          });
          const request = async (
            method: string,
            scope: Array<string>,
            body?: Omit<SecretChange, "name" | "repos">,
          ) => {
            const url = new URL(
              method === "GET"
                ? "https://example.test/secrets"
                : "https://example.test/secrets/KEY",
            );
            for (const repo of scope) {
              url.searchParams.append("repo", repo);
            }
            const response = await answerSecrets(
              new Request(url, { method, ...(body && { body: JSON.stringify(body) }) }),
              url,
              control,
            );
            expect(await response.text()).not.toContain("private-");
            return response.status;
          };
          const check = (scope: Array<string>, value: string) => {
            for (const id of [...repos, "failed", "empty", "unknown"]) {
              const values = store.valuesForAgent(id);
              const own = scope.includes(id);
              const expected = own ? value : "private-global";
              expect(values.map((v) => v.value)).toEqual(id === "unknown" ? [] : [expected]);
              const metadata = store.forAgent(id);
              expect(
                JSON.stringify([metadata, store.environmentVersion(id), secretsText(metadata, id)]),
              ).not.toContain("private-");
              expect(secretExports(values).includes("private-")).toBe(own && how.kind === "env");
              expect(store.typedForAgent(id).map((v) => v.value)).toEqual(
                own && how.kind === "typed" ? [expected] : [],
              );
            }
          };
          const value = `private-${suffix}`;
          expect(
            await request("PUT", [], {
              value: "private-global",
              use: parseSecretUse({ kind: "proxy", hosts: ["global.test"] }),
            }),
          ).toBe(200);
          expect(await request("PUT", initial, { value, use: parseSecretUse(how) })).toBe(200);
          check(initial, value);
          const source = initial.slice(0, 1).map((repo) => repo.toUpperCase());
          expect(await request("PUT", source, { value: `${value}-new`, moveTo: moved })).toBe(200);
          check(moved, `${value}-new`);
          if (removed.length) {
            expect(await request("DELETE", removed)).toBe(
              removed.some((repo) => moved.includes(repo)) ? 200 : 404,
            );
          }
          expect(await request("GET", [])).toBe(200);
          check(
            moved.filter((repo) => !removed.includes(repo)),
            `${value}-new`,
          );
        } finally {
          db.close();
        }
      },
    ),
  );
});

it("adds a proxy value only on the matching HTTPS hop and logs the name without headers or query", async () => {
  const log = vi.spyOn(console, "log").mockImplementation(() => {});
  const records: Array<EgressLogEntry> = [];
  const sent: Array<Request> = [];
  vi.stubGlobal("fetch", async (request: Request, init: RequestInit) => {
    sent.push(new Request(request, init));
    return Response.redirect("https://next.test/", 302);
  });
  const secrets = [
    {
      name: "PAY",
      value: "private-$&",
      updatedAt: 1,
      use: parseSecretUse({ kind: "proxy", hosts: ["*.pay.test/v1"] }),
    },
    {
      name: "E2B_API_KEY",
      value: "private-management",
      updatedAt: 1,
      use: parseSecretUse({ kind: "proxy", hosts: ["api.e2b.dev"] }),
    },
  ];
  objects.Control.getByName.mockReturnValue(
    fake({
      agentSecretHosts: async () => secretHosts(secrets),
      agentSecretHeaders: async (_id: string, host: string, path: string) =>
        secretHeaders(secrets, { host, path }),
      recordEgress: async (entry: EgressLogEntry) => {
        records.push(entry);
      },
    }),
  );
  const egress = new Egress(
    fake({ props: { target: "sandbox", owner: "ada", agentId: "test" }, waitUntil() {} }),
    fake({ OWNER: "ada" }),
  );
  const send = async (address: string, eligible: boolean, headers: Record<string, string> = {}) => {
    log.mockClear();
    records.length = 0;
    sent.length = 0;
    const response = await egress.fetch(new Request(`${address}?token=private-query`, { headers }));
    expect(response.status).toBe(302);
    expect(sent).toHaveLength(1);
    expect(sent[0]?.redirect).toBe("manual");
    expect(sent[0]?.headers.get("authorization")).toBe(eligible ? "Bearer private-$&" : null);
    expect(records).toHaveLength(1);
    expect(records[0]?.credential).toBe(eligible ? "PAY" : undefined);
    expect(JSON.stringify([records, log.mock.calls])).not.toContain("private-");
  };
  await fc.assert(
    fc.asyncProperty(
      label,
      fc.boolean(),
      fc.boolean(),
      fc.constantFrom(
        "http",
        "port",
        "origin",
        "sec-fetch-site",
        "folder",
        "apex",
        "other",
        "management",
        "encoded host",
        "encoded escape",
      ),
      fc.constantFrom("%2f", "%5C", "%252F", "%00", "%0a", "%7F", "%ff", "%25"),
      async (leaf, dot, nested, variant, escape) => {
        const host = `${leaf}.pay.test${dot ? "." : ""}`;
        const path = nested ? `/v1/${leaf}` : "/v1";
        const good = `https://${host}:443${path}`;
        await send(good, true);
        switch (variant) {
          case "http":
            return send(`http://${host}${path}`, false);
          case "port":
            return send(`https://${host}:8443${path}`, false);
          case "origin":
          case "sec-fetch-site":
            return send(good, false, { [variant]: "null" });
          case "folder":
            return send(`https://${host}/v10/${leaf}`, false);
          case "apex":
            return send(`https://pay.test${path}`, false);
          case "other":
            return send(`https://${host}.other.test${path}`, false);
          case "management":
            return send(`https://api.e2b.dev./${leaf}`, false);
          case "encoded host":
            await send(`https://${leaf}%2EpAy%2etest${path}`, true);
            return send(`https://${host}%2eother.test${path}`, false);
          case "encoded escape":
            return send(`https://${host}/v1/..${escape}${leaf}`, false);
        }
      },
    ),
  );
});
