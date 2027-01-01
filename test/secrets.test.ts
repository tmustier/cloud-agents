import { execFileSync } from "node:child_process";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vite-plus/test";
import { SecretStore } from "../src/secret-store.ts";
import {
  describeUse,
  parseSecretChange,
  parseSecretRepos,
  parseSecretUse,
  secretExports,
  secretHeaders,
  secretHosts,
  secretsText,
} from "../src/secrets.ts";
import type { SecretUse } from "../src/secrets.ts";

type SecretHeaderInput = { header?: string; basicUser?: string };

const proxy = (hosts: Array<string>, how: SecretHeaderInput = {}): SecretUse =>
  parseSecretUse({ kind: "proxy", hosts, ...how });

const secret = (name: string, value: string, use: SecretUse, repo?: string) => ({
  name,
  value,
  use,
  updatedAt: 1,
  ...(repo !== undefined && { repos: [repo] }),
});

/** Stands in for a platform object with only the parts used here. */
function fake<T>(parts: unknown): T {
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the point of a fake.
  return parts as T;
}

const at = (host: string, path = "/") => ({ host, path });

function store(
  agents: Record<string, string | null> = {},
  prepare: (database: DatabaseSync) => void = () => {},
  count: (read: number) => void = () => {},
): SecretStore {
  const database = new DatabaseSync(":memory:");
  prepare(database);
  database.exec("CREATE TABLE agents (id TEXT PRIMARY KEY, repo TEXT, checkout_failed INTEGER)");
  for (const [id, repo] of Object.entries(agents)) {
    database
      .prepare("INSERT INTO agents VALUES (?, ?, ?)")
      .run(id, repo, id.includes("not cloned") ? 1 : null);
  }
  const sql = {
    exec: (query: string, ...bindings: Array<string | number | null>) => {
      const statement = database.prepare(query);
      const isRead = /^(?:SELECT|PRAGMA)/.test(query) || query.includes("RETURNING");
      const rows = isRead ? statement.all(...bindings) : [];
      count(rows.length);
      const rowsWritten = isRead ? 0 : Number(statement.run(...bindings).changes);
      return { toArray: () => rows, rowsWritten };
    },
  };
  return new SecretStore(fake<SqlStorage>(sql));
}

describe("reading a secret", () => {
  it("says which a project's setup may have used", () => {
    const all = store();
    all.set({ name: "TOKEN", value: "one", use: proxy(["api.example.com"]) });
    all.set({ name: "API_KEY", value: "two", use: { kind: "env" }, repos: ["me/shop"] });
    all.set({ name: "NOTE", value: "three", use: { kind: "typed", form: "text" } });
    const names = ["TOKEN", "API_KEY", "NOTE", "NONE"];
    expect(names.filter((name) => all.reachesSetups(name))).toEqual(["TOKEN", "API_KEY"]);
  });

  it("refuses an add over the same name and scope, leaving replacement explicit", () => {
    const all = store();
    const use = proxy(["api.example.com"]);
    all.set({ name: "KEY", value: "first", use });
    const add = { createOnly: true, value: "second", use: { kind: "env" } };
    expect(() => all.set(parseSecretChange("KEY", undefined, add))).toThrow(
      "KEY already exists here. Open it to change its value.",
    );
    expect(all.set(parseSecretChange("KEY", ["me/shop"], add)).use.kind).toBe("env");
    expect(all.set({ name: "KEY", value: "new" }).use).toEqual(use);
  });
  it("takes hosts with paths, and reads what it stored the same way", () => {
    const use = proxy(["https://API.Stripe.com/v1", "*.example.com", "api.example.com/"]);
    expect(use).toEqual({
      kind: "proxy",
      hosts: ["api.stripe.com/v1/", "*.example.com", "api.example.com"],
      header: "Authorization: Bearer {secret}",
    });
    expect(parseSecretUse(structuredClone(use))).toEqual(use);
    expect(proxy(["a.example"], { header: "X-Api-Key" })).toMatchObject({
      header: "X-Api-Key: {secret}",
    });
  });

  it("tells repositories from every agent, and refuses anything else", () => {
    expect(parseSecretRepos([])).toBeUndefined();
    expect(parseSecretRepos(["https://github.com/me/shop"])).toEqual(["me/shop"]);
    expect(parseSecretRepos(["me/shop", "me/site", "Me/Shop"])).toEqual(["me/shop", "me/site"]);
    for (const given of [[""], [" "], ["shop"], ["none"], ["me/shop@dev"], ["me/a", ""]]) {
      expect(() => parseSecretRepos(given)).toThrow("a GitHub repository");
    }
    expect(parseSecretChange("A", ["me/a"], { moveTo: null }).moveTo).toBeNull();
    for (const moveTo of [[], [""], ["none"], "me/a", [7], {}]) {
      expect(() => parseSecretChange("A", ["me/a"], { moveTo })).toThrow("repositor");
    }
  });

  it("refuses what could not work or would give the value away", () => {
    for (const hosts of [[], ["*"], ["http://a.example"], ["a b"], ["a.example:x"]]) {
      expect(() => proxy(hosts)).toThrow();
    }
    expect(() => proxy(["a.example"], { header: "X-Key: fixed" })).toThrow("{secret}");
    expect(() => proxy(["a.example"], { header: "X", basicUser: "me" })).toThrow("not both");
    expect(() => parseSecretUse({ kind: "other" })).toThrow();
    for (const name of ["", "A-B", "1A", "A;rm"]) {
      expect(() => parseSecretChange(name, undefined, { value: "v" })).toThrow("named like");
    }
    expect(() => parseSecretChange("A", undefined, { value: "" })).toThrow("value");
    for (const repo of ["me/shop", "", 7, null]) {
      expect(() => parseSecretChange("A", undefined, { value: "v", repo })).toThrow("?repo=");
    }
    for (const path of [
      "v1/..",
      "v1/%2e%2e",
      "v1/../",
      "v1/%2E%2E/x",
      "./v1",
      "v1%2fb",
      "v1%252e",
      String.raw`v1\..`,
      "v1/\t..",
      "v1/*",
      "?a=/v1",
      "#/v1",
    ]) {
      expect(() => proxy([`a.example/${path}`])).toThrow("no plain path");
    }
  });
});

describe("what a request gets", () => {
  it("matches hosts and whole path parts only", () => {
    const secrets = [
      secret("PAY", "k1", proxy(["api.pay.example/v1"])),
      secret("ANY", "k2", proxy(["*.wide.example"], { header: "X-Key" })),
    ];
    expect(secretHeaders(secrets, at("api.pay.example", "/v1/charges"))).toEqual([
      { name: "authorization", value: "Bearer k1", secret: "PAY" },
    ]);
    expect(secretHeaders(secrets, at("api.pay.example", "/v1"))).toHaveLength(1);
    for (const path of [
      "/",
      "/v10/charges",
      "/v2/v1/",
      "/v1/%2e%2e/admin",
      "/v1/..%2fadmin",
      "/v1/x%2F..%2F..%2Fadmin",
      "/v1/%252e%252e%252fadmin",
      "/v1/..;/admin",
      "/v1/..%5cadmin",
      "/v1/%c0%ae%c0%ae/admin",
    ]) {
      expect(secretHeaders(secrets, at("api.pay.example", path))).toEqual([]);
    }
    expect(secretHeaders(secrets, at("eu.wide.example"))).toEqual([
      { name: "x-key", value: "k2", secret: "ANY" },
    ]);
    for (const host of ["wide.example", "evilwide.example", "api.pay.example.evil.example"]) {
      expect(secretHeaders(secrets, at(host, "/v1/"))).toEqual([]);
    }
    expect(secretHosts(secrets)).toEqual(["api.pay.example", "*.wide.example"]);
  });

  it("sends Basic authentication, and values as they are", () => {
    const [basic] = secretHeaders(
      [secret("GIT", "pä$&ss", proxy(["git.example"], { basicUser: "oauth2" }))],
      at("git.example"),
    );
    expect(Buffer.from(basic?.value.slice("Basic ".length) ?? "", "base64").toString()).toBe(
      "oauth2:pä$&ss",
    );
    const [plain] = secretHeaders([secret("A", "a$&b", proxy(["a.example"]))], at("a.example"));
    expect(plain?.value).toBe("Bearer a$&b");
  });

  it("sends two secrets in different headers, and the closer one of two in the same", () => {
    const secrets = [
      secret("EXACT", "exact", proxy(["api.example.com"])),
      secret("PATH", "path", proxy(["api.example.com/v1"])),
      secret("WIDE", "wide", proxy(["*.example.com/v1/long/path"]), "me/shop"),
      secret("APP", "app", proxy(["*.example.com"], { header: "X-App" })),
    ];
    const names = (path: string) =>
      secretHeaders(secrets, at("api.example.com", path)).map((header) => header.secret);
    expect(names("/v1/long/path").toSorted()).toEqual(["APP", "PATH"]);
    expect(names("/v2").toSorted()).toEqual(["APP", "EXACT"]);
    const same = [
      secret("OURS", "ours", proxy(["a.example"]), "me/shop"),
      secret("MINE", "mine", proxy(["a.example"])),
    ];
    expect(secretHeaders(same, at("a.example"))).toMatchObject([{ secret: "OURS" }]);
  });

  it("never sends an environment secret", () => {
    expect(secretHeaders([secret("A", "v", { kind: "env" })], at("a.example"))).toEqual([]);
  });
});

it("gives bash the real value of environment secrets only", () => {
  const value = `it's "$HOME" \`x\`\nline 2`;
  const text = secretExports([
    secret("PLAIN", value, { kind: "env" }),
    secret("HIDDEN", "s3cret", proxy(["a.example"])),
  ]);
  expect(text).not.toContain("s3cret");
  const shown = execFileSync("bash", ["-c", `${text}printf '%s|%s' "$PLAIN" "$HIDDEN"`]);
  expect(shown.toString()).toBe(`${value}|added-by-egress`);
});

describe("what an agent is told", () => {
  it("names secrets and their use, not their values", () => {
    const text = secretsText(
      [
        secret("PAY", "s3cret", proxy(["api.pay.example"])),
        secret("TOKEN", "s3cret", { kind: "env" }),
      ],
      "me/shop",
    );
    expect(text).toContain("- PAY: added to HTTPS requests to api.pay.example");
    expect(text).toContain("- $TOKEN");
    expect(text).toContain("--repo me/shop");
    expect(text).not.toContain("s3cret");
    expect(secretsText([], undefined)).toContain("no secrets");
  });

  it("describes each kind", () => {
    expect(describeUse({ kind: "env" })).toContain("readable by agents");
    expect(describeUse(proxy(["g.example"], { basicUser: "me" }))).toContain("Basic me:{secret}");
  });
});

describe("the store", () => {
  const env: SecretUse = { kind: "env" };

  const seeded = (agents?: Record<string, string | null>) => {
    const secrets = store(agents);
    secrets.set(parseSecretChange("SHARED", undefined, { value: "everyone", use: env }));
    secrets.set(parseSecretChange("MINE", undefined, { value: "m", use: env }));
    secrets.set(parseSecretChange("SHARED", ["me/Shop"], { value: "project", use: env }));
    secrets.set(parseSecretChange("OTHER", ["me/other"], { value: "o", use: env }));
    return secrets;
  };

  it("reads just the applicable rows to check for changes, without values, hosts or typed secrets", () => {
    let read = 0;
    const secrets = store(
      { shop: "me/shop", other: "me/other", "not cloned": "me/shop" },
      undefined,
      (rows) => {
        read += rows;
      },
    );
    for (let i = 0; i < 100; i++) {
      secrets.set({ name: `KEY${i}`, repos: ["me/other"], value: "elsewhere", use: env });
    }
    secrets.set({ name: "HIDDEN", value: "secret", use: proxy(["example.com"]) });
    secrets.set({ name: "TYPED", value: "secret", use: { kind: "typed", form: "text" } });
    secrets.set({ name: "SHARED", repos: ["me/shop", "me/app"], value: "secret", use: env });
    read = 0;
    const version = secrets.environmentVersion("shop");
    expect(version).toMatch(/^HIDDEN,SHARED:me\/shop:\d+$/);
    expect(read).toBe(4);
    read = 0;
    expect(secrets.forAgent("shop")).toHaveLength(3);
    expect(read).toBe(6);
    read = 0;
    expect(secrets.valuesForAgent("shop")).toHaveLength(3);
    expect(read).toBe(6);
    expect(secrets.environmentVersion("not cloned")).toBe("HIDDEN");
    expect(secrets.environmentVersion("missing")).toBe("");
    secrets.set({ name: "HIDDEN", value: "new" });
    expect(secrets.environmentVersion("shop")).toBe(version);
    secrets.set({ name: "SHARED", repos: ["me/app"], value: "rotated" });
    expect(secrets.environmentVersion("shop")).not.toBe(version);
    secrets.set({
      name: "HIDDEN",
      repos: ["me/shop"],
      value: "typed",
      use: { kind: "typed", form: "text" },
    });
    expect(secrets.environmentVersion("shop")).not.toContain("HIDDEN");
    secrets.remove("SHARED", ["me/shop"]);
    expect(secrets.environmentVersion("shop")).toBe("");
  });

  it("gives an agent its repository's secrets and everyone's, its repository's first", () => {
    const secrets = seeded({
      shop: "me/shop",
      "shop, not cloned": "me/shop",
      other: "me/other",
      none: null,
    });
    const values = (id: string) =>
      secrets.valuesForAgent(id).map(({ name, value }) => `${name}=${value}`);
    expect(values("shop")).toEqual(["MINE=m", "SHARED=project"]);
    expect(values("other")).toEqual(["MINE=m", "OTHER=o", "SHARED=everyone"]);
    expect(values("none")).toEqual(["MINE=m", "SHARED=everyone"]);
    expect(values("shop, not cloned")).toEqual(["MINE=m", "SHARED=everyone"]);
    expect(secrets.forAgent("shop")).toMatchObject([{ name: "MINE" }, { repos: ["me/Shop"] }]);
    expect(secrets.forRepo(undefined)).toHaveLength(2);
    expect(JSON.stringify([secrets.all(), secrets.forAgent("shop")])).not.toContain("everyone");
  });

  it("gives another owner's agent nothing, whatever it is asked", () => {
    const [ada, bob] = [seeded({ hers: null }), store({ his: null })];
    expect(ada.valuesForAgent("his")).toEqual([]);
    expect(ada.forAgent("his")).toEqual([]);
    expect(ada.valuesForAgent("unknown")).toEqual([]);
    expect(bob.valuesForAgent("his")).toEqual([]);
  });

  it("shares one secret between repositories, which any of them changes for all", () => {
    const agents = { a: "me/a", b: "Me/B", c: "me/c", none: null };
    const secrets = store(agents);
    const values = () =>
      Object.keys(agents).map((id) =>
        secrets
          .valuesForAgent(id)
          .map(({ value }) => value)
          .join(),
      );
    const set = (repos: Array<string> | undefined, change: unknown) =>
      secrets.set(parseSecretChange("KEY", repos, change));
    set(["me/b", "me/a"], { value: "one", use: env });
    expect(secrets.all()).toMatchObject([{ name: "KEY", repos: ["me/a", "me/b"] }]);
    expect(secrets.forRepo("me/a")).toMatchObject([{ repos: ["me/a", "me/b"] }]);

    set(["me/a"], { value: "two" });
    expect(values()).toEqual(["two", "two", "", ""]);
    expect(set(["me/b", "me/c"], { value: "three" }).repos).toEqual(["me/a", "me/b", "me/c"]);
    expect(values()).toEqual(["three", "three", "three", ""]);

    expect(set(["me/a", "me/b", "me/c"], { moveTo: ["me/c"] }).repos).toEqual(["me/c"]);
    expect(values()).toEqual(["", "", "three", ""]);
    expect(set(["me/c"], { moveTo: null }).repos).toBeUndefined();
    expect(values()).toEqual(["three", "three", "three", "three"]);
    set(undefined, { moveTo: ["me/a", "me/b"] });
    expect(values()).toEqual(["three", "three", "", ""]);

    expect(secrets.remove("KEY", ["me/a"])).toBe(true);
    expect(secrets.all()).toMatchObject([{ repos: ["me/b"] }]);
  });

  it("never replaces another secret of the same name by sharing one", () => {
    const secrets = store();
    const set = (repos: Array<string> | undefined, change: unknown) =>
      secrets.set(parseSecretChange("KEY", repos, change));
    set(undefined, { value: "everyone", use: env });
    set(["me/a"], { value: "a", use: env });
    set(["me/b"], { value: "b", use: env });
    const before = secrets.all();
    expect(() => set(["me/a"], { moveTo: ["me/a", "Me/B"] })).toThrow("another KEY for me/b");
    expect(() => set(["me/a"], { moveTo: null })).toThrow("another KEY for all repositories");
    expect(() => set(["me/a", "me/b"], { value: "c" })).toThrow("Remove one of the two first");
    expect(() => set(["me/c", "me/b"], { value: "c", use: env, createOnly: true })).toThrow(
      "KEY already exists in me/b",
    );
    expect(secrets.all()).toEqual(before);
  });

  it("keeps the secrets of a table made before they could be shared", () => {
    const secrets = store({ shop: "me/shop" }, (database) => {
      database.exec(`CREATE TABLE secrets (
        repo TEXT NOT NULL COLLATE NOCASE, name TEXT NOT NULL, how TEXT NOT NULL, value TEXT NOT NULL,
        updated_at INTEGER NOT NULL, PRIMARY KEY (repo, name))`);
      database.exec(`INSERT INTO secrets VALUES
        ('', 'ALL', '{"kind":"env"}', 'all', 1), ('me/shop', 'KEY', '{"kind":"env"}', 'old', 1),
        ('me/site', 'KEY', '{"kind":"env"}', 'other', 1)`);
    });
    expect(secrets.all()).toMatchObject([
      { name: "ALL" },
      { name: "KEY", repos: ["me/shop"] },
      { name: "KEY", repos: ["me/site"] },
    ]);
    secrets.set(parseSecretChange("KEY", ["me/shop"], { moveTo: ["me/shop", "me/app"] }));
    expect(secrets.valuesForAgent("shop")).toMatchObject([{ value: "all" }, { value: "old" }]);
  });

  it("changes the value or narrows use alone, refuses widening or kind switches without a value, and deletes", () => {
    const secrets = store({ shop: "me/shop" });
    const use = { kind: "proxy", hosts: ["a.example", "b.example"] };
    expect(() => secrets.set(parseSecretChange("KEY", undefined, { value: "one" }))).toThrow(
      "--host, --env, --card or --typed",
    );
    expect(() => secrets.set(parseSecretChange("KEY", undefined, { use }))).toThrow(
      "needs a value",
    );
    secrets.set(parseSecretChange("KEY", ["me/shop"], { value: "one", use }));
    secrets.set(parseSecretChange("KEY", ["Me/Shop"], { value: "two" }));
    expect(secrets.valuesForAgent("shop")).toMatchObject([
      { value: "two", use: { hosts: ["a.example", "b.example"] } },
    ]);
    // Narrowing hosts or changing header without re-entering value is allowed.
    secrets.set(
      parseSecretChange("KEY", ["me/shop"], {
        use: { kind: "proxy", hosts: ["a.example"], header: "X-Api-Key: {secret}" },
      }),
    );
    expect(secrets.valuesForAgent("shop")).toMatchObject([
      { value: "two", use: { hosts: ["a.example"], header: "X-Api-Key: {secret}" } },
    ]);
    // Widening hosts or changing kind without re-entering value is refused.
    expect(() =>
      secrets.set(
        parseSecretChange("KEY", ["me/shop"], {
          use: { kind: "proxy", hosts: ["a.example", "evil.example"] },
        }),
      ),
    ).toThrow("re-enter the value");
    expect(() =>
      secrets.set(parseSecretChange("KEY", ["me/shop"], { use: { kind: "env" } })),
    ).toThrow("re-enter the value");
    expect(() =>
      secrets.set(parseSecretChange("KEY", ["me/shop"], { use: { kind: "typed", form: "text" } })),
    ).toThrow("re-enter the value");
    // Changing kind or adding hosts WITH a new value is allowed.
    secrets.set(
      parseSecretChange("KEY", ["me/shop"], {
        value: "three",
        use: { kind: "proxy", hosts: ["b.example"] },
      }),
    );
    expect(secrets.valuesForAgent("shop")).toMatchObject([
      { value: "three", use: { hosts: ["b.example"] } },
    ]);
    expect(() =>
      secrets.set(parseSecretChange("KEY", ["me/shop"], { value: "two\nlines" })),
    ).toThrow("can't be sent");
    expect(secrets.remove("KEY", undefined)).toBe(false);
    expect(secrets.remove("KEY", ["me/shop"])).toBe(true);
    expect(secrets.all()).toEqual([]);
  });

  it("rejects reserved runtime variable names for both env and proxy secrets", () => {
    const secrets = store();
    for (const name of [
      "PATH",
      "BASH_ENV",
      "NODE_OPTIONS",
      "GH_TOKEN",
      "NPM_CONFIG_REGISTRY",
      "JAVA_TOOL_OPTIONS",
      "PIP_INDEX_URL",
      "LESSOPEN",
      "PS4",
      "XDG_CONFIG_HOME",
      "MAKEFLAGS",
    ]) {
      expect(() =>
        secrets.set(parseSecretChange(name, ["me/shop"], { value: "x", use: { kind: "env" } })),
      ).toThrow("reserved runtime variable");
      expect(() =>
        secrets.set(
          parseSecretChange(name, ["me/shop"], {
            value: "x",
            use: { kind: "proxy", hosts: ["api.example.com"] },
          }),
        ),
      ).toThrow("reserved runtime variable");
    }
  });
});
