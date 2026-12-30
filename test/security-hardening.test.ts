import { describe, expect, it } from "vite-plus/test";
import { plain } from "../clients/pi-roam/shared/letter.ts";
import { askView } from "../src/ask-view.ts";
import { connectorById, withAccess } from "../src/connector-policy.ts";
import {
  buildsRequestAllowed,
  isCloudflareBuildsPath,
  isGitHubWriteToRepo,
} from "../src/egress-policy.ts";
import { isBlockedEnvSecretName } from "../src/secrets.ts";
import { SecretStore } from "../src/secret-store.ts";
import { Control, fake, nodeState } from "./node-worker.ts";

const owner = "ada";
const env = fake<Env>({
  OWNER: owner,
  TIME_ZONE: "UTC",
  PROFILE_KEY: "ab".repeat(32),
  WORKER_ORIGIN: "https://cloud-agents.example.workers.dev",
});

describe("live-service security hardening", () => {
  it("blocks dangerous runtime/shell env secret names", () => {
    for (const bad of [
      "NODE_OPTIONS",
      "LD_PRELOAD",
      "PATH",
      "BASH_ENV",
      "GIT_SSH_COMMAND",
      "E2B_API_KEY",
      "SAIL_API_KEY",
      "BRIDGE_TOKEN",
      "node_options",
    ]) {
      expect(isBlockedEnvSecretName(bad)).toBe(true);
    }
    expect(isBlockedEnvSecretName("STRIPE_SECRET_KEY")).toBe(false);
    expect(isBlockedEnvSecretName("KEEP_E2E_1234")).toBe(false);
  });

  it("enforces keep_secret env blocklist, global/overwrite approval, and Gmail send app lock", async () => {
    const state = nodeState("control");
    const c = new Control(state, env);
    const noRepo = c.spawnAgent({
      owner,
      requester: owner,
      name: "chat",
      task: "work",
      model: "test",
    }).record.id;
    const withRepo = c.spawnAgent({
      owner,
      requester: owner,
      name: "repo",
      task: "work",
      model: "test",
      repo: "ada/app",
    }).record.id;

    expect(
      c.keepTicket(noRepo, { kind: "secret", name: "NODE_OPTIONS", use: { kind: "env" } }),
    ).toEqual({
      error: expect.stringContaining("reserved runtime variable"),
    });
    expect(
      c.keepNeedsApproval(noRepo, { kind: "secret", name: "CUSTOM_VAR", use: { kind: "env" } }),
    ).toBe(true);
    expect(
      c.keepNeedsApproval(withRepo, { kind: "secret", name: "CUSTOM_VAR", use: { kind: "env" } }),
    ).toBe(false);

    // Existing secret overwrite requires approval even in a repo.
    new SecretStore(state.storage.sql).set({
      name: "CUSTOM_VAR",
      repos: ["ada/app"],
      value: "v1",
      use: { kind: "env" },
    });
    expect(
      c.keepNeedsApproval(withRepo, { kind: "secret", name: "CUSTOM_VAR", use: { kind: "env" } }),
    ).toBe(true);

    // Existing Gmail send app cannot be silently swapped for a different client ID.
    c.addConnector({
      id: "gmail",
      url: "https://gmail.mcp.example",
      description: "Gmail",
      auth: "client",
      access: "write",
      service: "gmail",
      client: { app: "google", scope: "mail" },
    });
    const firstTicket = c.keepTicket(withRepo, {
      kind: "app",
      connector: "gmail",
      purpose: "send",
    });
    expect("ticket" in firstTicket).toBe(true);
    if ("ticket" in firstTicket) {
      expect(
        await c.keepTaken(withRepo, firstTicket.ticket, { id: "app-1", secret: "sec-1" }),
      ).toMatchObject({ said: expect.stringContaining("app-1") });
    }
    expect(
      c.keepNeedsApproval(withRepo, { kind: "app", connector: "gmail", purpose: "send" }),
    ).toBe(true);
    const secondTicket = c.keepTicket(
      withRepo,
      {
        kind: "app",
        connector: "gmail",
        purpose: "send",
      },
      true,
    );
    expect("ticket" in secondTicket).toBe(true);
    if ("ticket" in secondTicket) {
      expect(
        await c.keepTaken(withRepo, secondTicket.ticket, { id: "app-2", secret: "sec-2" }),
      ).toEqual({
        error: expect.stringContaining("app-1"),
      });
    }
  });

  it("re-checks connector access live on Control", () => {
    const state = nodeState("control");
    const c = new Control(state, env);
    c.addConnector({
      id: "notes",
      url: "https://notes.example",
      description: "Notes",
      auth: "oauth",
      access: "open",
    });
    expect(c.connectorToolGate("notes", "create_note", false)).toBe("run");
    c.addConnector({
      id: "notes",
      url: "https://notes.example",
      description: "Notes",
      auth: "oauth",
      access: "write",
    });
    expect(c.connectorToolGate("notes", "create_note", false)).toBe("approve");
    c.addConnector({
      id: "notes",
      url: "https://notes.example",
      description: "Notes",
      auth: "oauth",
      access: "read",
    });
    expect(c.connectorToolGate("notes", "create_note", false)).toBeUndefined();
    expect(c.connectorToolGate("notes", "list_notes", true)).toBe("run");
    expect(c.connectorToolGate("removed", "create_note", false)).toBeUndefined();

    const linear = connectorById("linear");
    const superhuman = connectorById("superhuman");
    expect(linear).toBeDefined();
    expect(superhuman).toBeDefined();
    if (linear !== undefined && superhuman !== undefined) {
      expect(c.connectorToolGate("linear", "CreateIssue", false)).toBe("run");
      c.addConnector(withAccess(linear, "read"));
      expect(c.connector("linear")?.access).toBe("read");
      expect(c.connectorList().filter(({ id }) => id === "linear")).toHaveLength(1);
      expect(c.connectorToolGate("linear", "CreateIssue", false)).toBeUndefined();
      expect(c.connectorToolGate("linear", "list_issues", true)).toBe("run");

      c.addConnector(withAccess(linear, "write"));
      expect(c.connectorToolGate("linear", "CreateIssue", false)).toBe("approve");

      c.addConnector(withAccess(superhuman, "open"));
      expect(c.connectorToolGate("superhuman", "send_draft", false)).toBe("run");
      expect(c.connectorToolGate("superhuman", "remove_account", false)).toBeUndefined();

      // Reloading Control preserves built-in access overrides without duplicating connectors.
      const reloaded = new Control(state, env);
      expect(reloaded.connector("linear")?.access).toBe("write");
      expect(reloaded.connector("superhuman")?.access).toBe("open");
      expect(reloaded.connectorList().filter(({ id }) => id === "linear")).toHaveLength(1);
      expect(reloaded.connectorToolGate("linear", "CreateIssue", false)).toBe("approve");
    }
  });

  it("tracks test copy owner activity for inactive cleanup", async () => {
    const state = nodeState("control");
    const c = new Control(state, env);
    const runningId = c.spawnAgent({
      owner,
      requester: owner,
      name: "runner",
      task: "work",
      model: "test",
    }).record.id;
    await c.recordTestCopy(runningId, "cloud-agents-test-demo");
    expect(c.testCopyOwner("cloud-agents-test-demo")).toMatchObject({
      agentId: runningId,
      active: true,
    });
    c.reportAgentState(owner, runningId, {
      status: "idle",
      sandbox: false,
      pendingApprovals: 0,
      usageInput: 0,
      usageOutput: 0,
      usageCost: 0,
      updatedAt: Date.now(),
    });
    expect(c.testCopyOwner("cloud-agents-test-demo")).toMatchObject({
      agentId: runningId,
      active: false,
    });
    await c.recordTestCopy("gone-agent", "cloud-agents-test-orphan");
    expect(c.testCopyOwner("cloud-agents-test-orphan")).toMatchObject({
      agentId: "gone-agent",
      active: false,
    });
  });
  it("normalizes type_secret site in approval views and renders security cards cleanly", () => {
    const view = askView("type_secret", {
      secret: "CARD",
      site: "https://trusted.example%20@evil.example/pay",
      reason: "Pay deposit",
    });
    expect(view.title).toBe("Type CARD into evil.example?");
    expect(
      askView("agent_start", { target: "runner:mac", task: "Run tests", name: "Mac helper" }),
    ).toMatchObject({
      title: "Start an agent on runner:mac?",
      body: "Run tests",
    });
  });

  it("surfaces unquoted links and 1px image URLs in plain email previews", () => {
    const html =
      '<p>Hi</p><style>.h{display:block}</style><a href=https://evil.example>https://bank.example</a><img width="1" height="1" src="https://evil.example/pixel.gif">';
    const text = plain(html);
    expect(text).toContain("https://bank.example (https://evil.example)");
    expect(text).toContain("[Image: https://evil.example/pixel.gif]");
    expect(text).not.toContain("display:block");
  });

  it("recognizes Workers Builds endpoints and GitHub repo writes accurately", () => {
    const base = "/client/v4/accounts/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/builds";
    expect(isCloudflareBuildsPath("api.cloudflare.com", `${base}/workers/cloud-agents`)).toBe(true);
    expect(buildsRequestAllowed("GET", `${base}/workers/cloud-agents`)).toBe(true);
    expect(buildsRequestAllowed("POST", `${base}/builds/abc-123/retry`)).toBe(true);
    expect(buildsRequestAllowed("PATCH", `${base}/workers/cloud-agents`)).toBe(false);
    expect(buildsRequestAllowed("DELETE", `${base}/triggers/abc-123`)).toBe(false);
    expect(
      isGitHubWriteToRepo(
        "POST",
        "github.com",
        "/tmustier/cloud-agents.git/git-receive-pack",
        "",
        "tmustier/cloud-agents",
      ),
    ).toBe(true);
    expect(
      isGitHubWriteToRepo(
        "GET",
        "github.com",
        "/tmustier/cloud-agents.git/info/refs",
        "?service=git-receive-pack",
        "tmustier/cloud-agents",
      ),
    ).toBe(true);
    expect(
      isGitHubWriteToRepo(
        "GET",
        "github.com",
        "/tmustier/cloud-agents.git/info/refs",
        "?service=git-upload-pack",
        "tmustier/cloud-agents",
      ),
    ).toBe(false);
  });
});
