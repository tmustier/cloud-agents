import { expect, it } from "vite-plus/test";
import { cli } from "./clients-cli.ts";
import { fc } from "./property.ts";

const writes: Array<[string, string]> = [
  ["workspace sharing prompt", "PUT /workspace"],
  ["projects add one --repo demo/site", "POST /projects"],
  ["projects set one --name two --sharing view", "PUT /projects/p"],
  ["projects rm one", "DELETE /projects/p"],
  ["mv a one", "POST /agents/a/project"],
  ["share a view", "POST /agents/a/sharing"],
  ["users add max --name Max --admin", "POST /users"],
  ["users disable max", "DELETE /users/max"],
  ["tokens create --owner max --label local", "POST /tokens"],
  ["tokens revoke old", "DELETE /tokens/old"],
  ["login openai-codex --link", "POST /logins"],
  ["creds rm example", "DELETE /credentials/example"],
  ["details address Home --city Bath --default", "PUT /details"],
  ["details phone +15555550123", "PUT /details"],
  ["details rm email", "PUT /details"],
  ["secrets rm ONE --repo demo/site", "DELETE /secrets/ONE?repo=demo%2Fsite"],
  ["connectors add service --account home", "PUT /connectors/service-home"],
  ["connectors add demo https://mcp.example --access read", "PUT /connectors/demo"],
  ["approve abcdef", "POST /approvals/abcdef"],
  ["connect demo", "POST /connectors/demo"],
  ["accounts demo add", "POST /connectors/demo/accounts"],
  ["disconnect demo", "DELETE /connectors/demo"],
  ["sandbox-provider e2b", "PUT /sandbox-provider"],
  ["profiles create demo", "POST /profiles"],
  ["profiles delete demo", "DELETE /profiles/demo"],
  ["profile a --none", "PUT /agents/a/profile"],
  ["network a off", "PUT /agents/a/network"],
  ["runners add laptop --cwd /work", "POST /runners"],
  ["runners revoke laptop", "DELETE /runners/laptop"],
  ["jobs run check", "POST /jobs/check/run"],
  ["jobs stop check", "POST /jobs/check/stop"],
  ["jobs rm check", "DELETE /jobs/check"],
  ["jobs unwatch check", "DELETE /job-watches/check"],
  ["setups rm demo/site", "DELETE /setups/demo/site"],
  ["stop --tree a", "POST /agents/a/stop"],
  ["abort a", "POST /agents/a/abort"],
  ["archive a", "POST /agents/a/archive"],
  ["restore a", "POST /agents/a/restore"],
  ["watches a --stop demo/site#1", "POST /agents/a/watches"],
  ["schedules a --run monitor", "POST /agents/a/schedules"],
  ["checkpoint-sandbox a", "POST /agents/a/checkpoint-sandbox"],
  ["use-previous-backup a", "POST /agents/a/use-previous-backup"],
  ["stop-sandbox a", "POST /agents/a/stop-sandbox"],
  ["slack-config --bot-token example", "PUT /credentials/slack-bot"],
];

const reply = ({ path }: { path: string }) =>
  path === "/runners"
    ? Response.json({ runner: { id: "laptop" }, token: "rnr_sample" })
    : Response.json({ projects: [{ id: "p", name: "One" }], state: "done" });

it("each command writes once to the advertised destination", async () => {
  for (const [line, action] of writes) {
    const run = await cli(line.split(" "), reply);
    expect(run.code, line).toBe(0);
    expect(
      run.requests
        .filter(({ method }) => method !== "GET")
        .map(({ method, path }) => `${method} ${path}`),
      line,
    ).toEqual([action]);
  }
});

it("an unknown option anywhere cancels the whole invocation", async () => {
  const typo = fc.oneof(
    fc.constantFrom("--dry-run", "--help", "--alll"),
    fc.uuid().map((id) => `--${id}`),
  );
  await fc.assert(
    fc.asyncProperty(fc.constantFrom(...writes), typo, fc.nat(), async ([line], bad, slot) => {
      const args = line.split(" ");
      const invalid = args.toSpliced(1 + (slot % args.length), 0, bad);
      const run = await cli(invalid, reply);
      expect(run.requests, invalid.join(" ")).toEqual([]);
      expect(run.code).toBe(1);
    }),
  );
});

it("unknown subcommands do not silently list records or fall through to a write", async () => {
  const group = fc.constantFrom(
    "users",
    "tokens",
    "creds",
    "details",
    "secrets",
    "instructions",
    "connectors",
    "profiles",
    "runners",
    "runner",
    "setups",
    "jobs",
    "workspace",
    "projects",
  );
  await fc.assert(
    fc.asyncProperty(group, fc.string(), async (command, suffix) => {
      const run = await cli([command, `unknown${suffix}`], () => Response.json([]));
      expect(run.requests).toEqual([]);
      expect(run.code).toBe(1);
    }),
  );
});

it("a flag can't supply a missing value or be ignored on a different subcommand", async () => {
  const invalid = [
    "users add max --name --admin",
    "tokens create --label --owner",
    "secrets rm ONE --env",
    "details rm phone --default",
    "connectors add service http://mcp.example",
    "connectors add service --access read",
    "connect demo --app-secret-cmd ignored",
    "projects rm one --sharing view",
    "schedules a --stop one --run another",
    "runners add laptop --name --save",
    "slack-config --bot-token --signing-secret",
  ];
  for (const line of invalid) {
    const run = await cli(line.split(" "));
    expect(run.requests, line).toEqual([]);
    expect(run.code, line).toBe(1);
  }
});
