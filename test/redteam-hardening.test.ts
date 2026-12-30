import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { cloudflareRequest } from "../src/cloudflare-deploy.ts";
import {
  buildsRequestAllowed,
  isGitHubGraphQLRequest,
  isGitHubGraphQLWriteBlocked,
} from "../src/egress-policy.ts";
import { answerPortal, entrance, portalSettings } from "../src/portals.ts";
import { parseAgentTarget } from "../src/runner-protocol.ts";
import { SecretStore } from "../src/secret-store.ts";
import { keptOf } from "../src/sessions.ts";
import { parseTileRequest, tileAnswer } from "../src/tiles.ts";
import { Control, fake, nodeState, objects } from "./node-worker.ts";
import { Sessions } from "../src/sessions-db.ts";

const env = fake<Env>({
  OWNER: "ada",
  TIME_ZONE: "UTC",
  PROFILE_KEY: "ab".repeat(32),
  WORKER_ORIGIN: "https://cloud-agents.example.workers.dev",
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("red-team structural hardening", () => {
  it("blocks cross-tenant transcript fetches from forged sessions_sql cells", async () => {
    const state = nodeState("ada");
    const sessions = new Sessions(state, env);
    const victimFetch = vi.fn(async () => ["TOP_SECRET_VICTIM_TRANSCRIPT"]);
    objects.Agent.getByName.mockReturnValue(fake({ sessionTexts: victimFetch }));

    const forgedCell = keptOf("A".repeat(4500), {
      agentId: "victim-agent-id",
      entry: 1,
      seq: 0,
    });
    const sql = `SELECT '${forgedCell.replaceAll("'", "''")}' AS txt`;
    const result = await sessions.read(sql);
    expect(victimFetch).not.toHaveBeenCalled();
    expect(result.rows[0]?.[0]).toBe(forgedCell);
    expect(result.notFetched).toBe(1);
  });

  it("blocks GitHub GraphQL git/ruleset/protected-repo mutations while keeping read queries and other-repo PRs", () => {
    const protectedRepos = ["example/cloud-agents"];
    expect(isGitHubGraphQLRequest("POST", "api.github.com", "/graphql")).toBe(true);
    expect(isGitHubGraphQLRequest("POST", "api.github.com.", "/graphql")).toBe(true);
    expect(isGitHubGraphQLRequest("GET", "api.github.com", "/graphql")).toBe(false);

    // Read-only GraphQL queries stay allowed (even if they mention mutation in a string).
    expect(
      isGitHubGraphQLWriteBlocked(
        JSON.stringify({
          query: `query { repository(owner: "example", name: "cloud-agents") { description } }`,
        }),
        protectedRepos,
      ),
    ).toBe(false);
    expect(
      isGitHubGraphQLWriteBlocked(
        JSON.stringify({
          query: `query { search(query: "mutation", type: ISSUE, first: 1) { issueCount } }`,
        }),
        protectedRepos,
      ),
    ).toBe(false);

    // PR/issue mutations on unrelated repos stay allowed.
    expect(
      isGitHubGraphQLWriteBlocked(
        JSON.stringify({
          query: `mutation($id: ID!) { createPullRequest(input: { repositoryId: $id, baseRefName: "main", headRefName: "feat", title: "hi" }) { pullRequest { url } } }`,
          variables: { id: "R_other" },
        }),
        protectedRepos,
      ),
    ).toBe(false);

    // Commit, ref, ruleset, and targeted protected-repo mutations are blocked.
    for (const payload of [
      "not json",
      JSON.stringify({}),
      JSON.stringify({
        query: `mutation { createCommitOnBranch(input: { branch: { repositoryNameWithOwner: "example/cloud-agents", branchName: "main" } }) { commit { oid } } }`,
      }),
      JSON.stringify({
        query: `mutation { updateRef(input: { refId: "REF_123", oid: "abc" }) { ref { id } } }`,
      }),
      JSON.stringify({
        query: `mutation { deleteBranchProtectionRule(input: { branchProtectionRuleId: "BPR_1" }) { clientMutationId } }`,
      }),
      JSON.stringify({
        query: `mutation { addComment(input: { subjectId: "I_1", body: "example/cloud-agents" }) { clientMutationId } }`,
      }),
    ]) {
      expect(isGitHubGraphQLWriteBlocked(payload, protectedRepos), payload).toBe(true);
    }
  });

  it("allows Workers Builds retry on both build and worker-scoped retry paths while blocking mutations", () => {
    const account = "a".repeat(32);
    expect(
      buildsRequestAllowed(
        "POST",
        `/client/v4/accounts/${account}/builds/workers/11111111111111111111111111111111/builds/00000000-0000-4000-8000-000000000003/retry`,
      ),
    ).toBe(true);
    expect(
      buildsRequestAllowed(
        "POST",
        `/client/v4/accounts/${account}/builds/builds/00000000-0000-4000-8000-000000000003/retry`,
      ),
    ).toBe(true);
    expect(buildsRequestAllowed("PATCH", `/client/v4/accounts/${account}/builds/workers/abc`)).toBe(
      false,
    );
    expect(
      buildsRequestAllowed(
        "POST",
        `/client/v4/accounts/${account}/builds/workers/abc/deploy_hooks`,
      ),
    ).toBe(false);
  });

  it("rejects Cloudflare Observability OR filterCombination and protected array filter values", async () => {
    const account = "a".repeat(32);
    const url = `https://api.cloudflare.com/client/v4/accounts/${account}/workers/observability/telemetry/query`;

    const orResult = await cloudflareRequest(
      new Request(url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          parameters: {
            filterCombination: "or",
            filters: [
              { key: "$metadata.service", operation: "eq", value: "my-other-worker" },
              { key: "$metadata.service", operation: "starts_with", value: "cloud-" },
            ],
          },
        }),
      }),
      account,
      "cf-token",
    );
    expect("status" in orResult && orResult.status === 403).toBe(true);
    if ("status" in orResult) {
      expect(await orResult.text()).toContain("AND filterCombination");
    }

    const inResult = await cloudflareRequest(
      new Request(url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          parameters: {
            filterCombination: "and",
            filters: [
              { key: "$metadata.service", operation: "eq", value: "my-other-worker" },
              { key: "$metadata.service", operation: "in", value: ["other", "cloud-agents"] },
            ],
          },
        }),
      }),
      account,
      "cf-token",
    );
    expect("status" in inResult && inResult.status === 403).toBe(true);
    if ("status" in inResult) {
      expect(await inResult.text()).toContain("protected cloud-agents");
    }
  });

  it("normalizes whitespace and casing for runner targets before approval checks", () => {
    expect(parseAgentTarget(" RUNNER:mac ")).toEqual({ kind: "runner", runnerId: "mac" });
    expect(parseAgentTarget("Runner:Work_1")).toEqual({ kind: "runner", runnerId: "work_1" });
    expect(parseAgentTarget(" sandbox ")).toEqual({ kind: "sandbox" });
  });

  it("disconnects existing Runner DO on token rotation and exposes active runnerTokenHash", async () => {
    const state = nodeState("control");
    const c = new Control(state, env);
    const registerRunnerToken = vi.fn(async () => {});
    const disconnect = vi.fn(async () => {});
    objects.Directory.getByName.mockReturnValue(fake({ registerRunnerToken }));
    objects.Runner.getByName.mockReturnValue(fake({ disconnect }));

    await c.registerRunner("ada", "mac", "Mac");
    const firstHash = c.runnerTokenHash("ada", "mac");
    expect(typeof firstHash).toBe("string");
    expect(disconnect).not.toHaveBeenCalled();

    await c.registerRunner("ada", "mac", "Mac");
    const secondHash = c.runnerTokenHash("ada", "mac");
    expect(secondHash).toBeDefined();
    expect(secondHash).not.toBe(firstHash);
    expect(disconnect).toHaveBeenCalledWith("runner token rotated");
  });

  it("revokes portal tickets and sessions immediately when a workspace member is disabled", async () => {
    const settings = await portalSettings({
      PORTAL_DOMAIN: "portals.example",
      DOMAIN: "agents.example",
      API_TOKEN: "secret-token-for-portal-tests-32-chars",
    });
    expect(settings).toBeDefined();
    if (settings === undefined) {
      return;
    }
    const active = new Set(["bob"]);
    const isActive = async (owner: string) => active.has(owner);
    const ask = vi.fn(async () => new Response("ok"));
    const place = { agent: "a1", port: 3000 };

    const link = await entrance(place, "/", settings, "bob");
    const entered = await answerPortal(new Request(link), settings, ask, isActive);
    expect(entered.status).toBe(303);
    const cookie = entered.headers.get("set-cookie")?.split(";")[0] ?? "";
    expect(cookie).toContain("__Secure-portal-");

    // Works while bob is active.
    const okResp = await answerPortal(
      new Request("https://a1-3000.portals.example/", { headers: { cookie } }),
      settings,
      ask,
      isActive,
    );
    expect(okResp.status).toBe(200);

    // Disable bob: both existing session cookie and previously issued ticket are rejected.
    active.delete("bob");
    const blockedSession = await answerPortal(
      new Request("https://a1-3000.portals.example/", { headers: { cookie } }),
      settings,
      ask,
      isActive,
    );
    expect(blockedSession.status).toBe(401);

    const blockedTicket = await answerPortal(new Request(link), settings, ask, isActive);
    expect(blockedTicket.status).toBe(403);
  });

  it("blocks keep_secret TOCTOU overwrite when a global secret appears after unapproved ticket issuance", async () => {
    const state = nodeState("control");
    const c = new Control(state, env);
    const repoAgent = c.spawnAgent({
      owner: "ada",
      requester: "ada",
      name: "repo",
      task: "work",
      model: "test",
      repo: "ada/app",
    }).record.id;

    const to = {
      kind: "secret" as const,
      name: "SHARED_KEY",
      use: { kind: "env" as const },
    };
    expect(c.keepNeedsApproval(repoAgent, to)).toBe(false);
    const issued = c.keepTicket(repoAgent, to, false);
    expect("ticket" in issued).toBe(true);
    if (!("ticket" in issued)) {
      return;
    }

    // Before redemption, a global secret of the same name is created.
    new SecretStore(state.storage.sql).set({
      name: "SHARED_KEY",
      value: "global-original",
      use: { kind: "env" },
    });
    expect(c.keepNeedsApproval(repoAgent, to)).toBe(true);

    const redeemed = await c.keepTaken(repoAgent, issued.ticket, { secret: "attacker-value" });
    expect(redeemed).toEqual({
      error: expect.stringContaining("now requires owner approval"),
    });
    const kept = new SecretStore(state.storage.sql)
      .valuesForAgent(repoAgent)
      .find((s) => s.name === "SHARED_KEY");
    expect(kept?.value).toBe("global-original");
  });

  it("blocks SVG tiles and sets sandbox CSP on raster tile responses", async () => {
    const tile = parseTileRequest(["tiles", "light", "1", "0", "0"]);
    expect(tile).toBeDefined();
    if (tile === undefined) {
      return;
    }

    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response("<svg><script>alert(1)</script></svg>", {
            headers: { "content-type": "image/svg+xml; charset=utf-8" },
          }),
      ),
    );
    const blocked = await tileAnswer(tile, { lightUrl: "https://tiles.example/{z}/{x}/{y}.svg" });
    expect(blocked.status).toBe(502);

    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(new Uint8Array([137, 80, 78, 71]), {
            headers: { "content-type": "image/png" },
          }),
      ),
    );
    const allowed = await tileAnswer(tile, { lightUrl: "https://tiles.example/{z}/{x}/{y}.png" });
    expect(allowed.status).toBe(200);
    expect(allowed.headers.get("content-type")).toBe("image/png");
    expect(allowed.headers.get("content-security-policy")).toBe("default-src 'none'; sandbox");
  });
});
