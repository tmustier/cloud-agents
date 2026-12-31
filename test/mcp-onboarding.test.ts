import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { JsonObject } from "@earendil-works/pi-durable";
import { afterEach, describe, expect, it } from "vite-plus/test";
import {
  MCP_CLIENTS,
  detectClients,
  installMcpClient,
  upsertCodexToml,
} from "../cli/mcp-install.ts";
import {
  bootstrapSecretsPath,
  cliConfigPath,
  createOnboardingSurface,
  parseEnvContent,
} from "../cli/mcp-onboarding.ts";
import { McpServer } from "../src/mcp/protocol.ts";
import type { ApiClient } from "../src/mcp/remote-tools.ts";
import { isJsonObject } from "../src/parse.ts";

const tempDirs: Array<string> = [];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir !== undefined) {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

function createTestOnboardingServer(repoDir: string, configDir: string) {
  const secrets = new Set<string>();
  const api: ApiClient = {
    baseUrl: () => undefined,
    isLocal: true,
    local: {
      readLocalFile: async () => ({ bytes: new Uint8Array(), name: "test" }),
      writeDownloadFile: async (filename) => filename,
      readValueFromCmd: async (command) => {
        if (command === "fake-token-cmd") {
          return "ca_1234567890abcdef1234567890abcdef1234567890abcdef";
        }
        throw new Error(`unexpected command ${command}`);
      },
      readGithubToken: async () => "ghp_1234567890123456789012345",
      readAuthJson: async () => ({}),
      saveTokenToFile: async () => "",
    },
    request: async () => ({
      status: 200,
      headers: new Headers({ "content-type": "application/json" }),
      body: new TextEncoder().encode("{}"),
    }),
  };
  const surface = createOnboardingSurface({
    repoDir,
    configDir,
    api,
    rememberSecret: (value) => secrets.add(value),
  });
  return new McpServer({
    tools: surface.tools,
    resources: surface.resources,
    prompts: [],
    extraSecrets: () => [...secrets],
  });
}

async function callTool(server: McpServer, name: string, args: JsonObject) {
  const reply = await server.handlePayload({
    jsonrpc: "2.0",
    id: 1,
    method: "tools/call",
    params: { name, arguments: args },
  });
  if (!isJsonObject(reply) || !isJsonObject(reply["result"])) {
    throw new Error(`Unexpected reply: ${JSON.stringify(reply)}`);
  }
  const result = reply["result"];
  const content = Array.isArray(result["content"]) ? result["content"] : [];
  const first = content[0];
  const text = isJsonObject(first) && typeof first["text"] === "string" ? first["text"] : "";
  return { isError: result["isError"] === true, text };
}

describe("MCP local onboarding tools", () => {
  it("enforces .env allowlist, rejects secrets, validates owner/portal, and guards account change", async () => {
    const repoDir = makeTempDir("mcp-repo-");
    const configDir = makeTempDir("mcp-cfg-");
    writeFileSync(join(repoDir, ".env"), "# Existing comment\nCLOUD_AGENTS_TIME_ZONE=UTC\n");

    const server = createTestOnboardingServer(repoDir, configDir);

    const secretReject = await callTool(server, "onboarding_env", {
      action: "set",
      values: { API_TOKEN: "should-never-be-written" },
    });
    expect(secretReject.isError).toBe(true);
    expect(secretReject.text).toContain("Refusing to write secret");

    const badOwner = await callTool(server, "onboarding_env", {
      action: "set",
      values: { CLOUD_AGENTS_OWNER: "admin" },
    });
    expect(badOwner.isError).toBe(true);
    expect(badOwner.text).toContain("Invalid owner id");

    const badPortal = await callTool(server, "onboarding_env", {
      action: "set",
      values: {
        CLOUD_AGENTS_DOMAIN: "agents.example.com",
        PORTAL_DOMAIN: "portals.example.com",
      },
    });
    expect(badPortal.isError).toBe(true);
    expect(badPortal.text).toContain("domain of their own");

    const acct1 = "a".repeat(32);
    const acct2 = "b".repeat(32);

    const badAccount = await callTool(server, "onboarding_env", {
      action: "set",
      values: { CLOUDFLARE_ACCOUNT_ID: "not-hex-account" },
    });
    expect(badAccount.isError).toBe(true);

    const injectionReject = await callTool(server, "onboarding_env", {
      action: "set",
      values: { MAP_TILE_ATTRIBUTION: "$(touch /tmp/pwn)" },
    });
    expect(injectionReject.isError).toBe(true);

    const newlineReject = await callTool(server, "onboarding_env", {
      action: "set",
      values: { MAP_TILE_ATTRIBUTION: "ok\nCLOUDFLARE_ACCOUNT_ID=bad" },
    });
    expect(newlineReject.isError).toBe(true);

    const validSet = await callTool(server, "onboarding_env", {
      action: "set",
      values: {
        CLOUDFLARE_ACCOUNT_ID: acct1,
        CLOUD_AGENTS_OWNER: "alice",
        CLOUD_AGENTS_DOMAIN: "agents.example.com",
        PORTAL_DOMAIN: "alice-portals.dev",
        MAP_TILE_ATTRIBUTION: "OpenStreetMap's contributors",
      },
    });
    expect(validSet.isError).toBe(false);
    const written = readFileSync(join(repoDir, ".env"), "utf8");
    expect(written).toContain("# Existing comment");
    expect(written).toContain(`CLOUDFLARE_ACCOUNT_ID=${acct1}`);
    expect(written).toContain("CLOUD_AGENTS_OWNER=alice");
    expect(written).toContain(String.raw`MAP_TILE_ATTRIBUTION='OpenStreetMap'\''s contributors'`);
    expect(parseEnvContent(written).get("MAP_TILE_ATTRIBUTION")).toBe(
      "OpenStreetMap's contributors",
    );

    const accountGuard = await callTool(server, "onboarding_env", {
      action: "set",
      values: { CLOUDFLARE_ACCOUNT_ID: acct2 },
    });
    expect(accountGuard.isError).toBe(true);
    expect(accountGuard.text).toContain("confirmAccountChange: true");

    const accountConfirmed = await callTool(server, "onboarding_env", {
      action: "set",
      values: { CLOUDFLARE_ACCOUNT_ID: acct2 },
      confirmAccountChange: true,
    });
    expect(accountConfirmed.isError).toBe(false);
    expect(
      parseEnvContent(readFileSync(join(repoDir, ".env"), "utf8")).get("CLOUDFLARE_ACCOUNT_ID"),
    ).toBe(acct2);
  });

  it("generates 0600 bootstrap secrets outside git without leaking raw bytes", async () => {
    const repoDir = makeTempDir("mcp-repo-");
    const configDir = makeTempDir("mcp-cfg-");
    const server = createTestOnboardingServer(repoDir, configDir);

    const res = await callTool(server, "onboarding_prepare_secrets", {});
    expect(res.isError).toBe(false);

    const secPath = bootstrapSecretsPath(configDir);
    expect(existsSync(secPath)).toBe(true);
    expect(statSync(secPath).mode & 0o777).toBe(0o600);

    const onDisk = parseEnvContent(readFileSync(secPath, "utf8"));
    const apiToken = onDisk.get("API_TOKEN") ?? "";
    const profileKey = onDisk.get("PROFILE_KEY") ?? "";
    expect(apiToken).toMatch(/^[0-9a-f]{64}$/);
    expect(profileKey).toMatch(/^[0-9a-f]{64}$/);

    expect(res.text).not.toContain(apiToken);
    expect(res.text).not.toContain(profileKey);
    const parsed: unknown = JSON.parse(res.text);
    expect(isJsonObject(parsed)).toBe(true);
    if (isJsonObject(parsed) && isJsonObject(parsed["apiToken"])) {
      expect(parsed["apiToken"]["present"]).toBe(true);
      expect(String(parsed["apiToken"]["sha256Prefix"])).toHaveLength(12);
    }

    const second = await callTool(server, "onboarding_prepare_secrets", { overwrite: false });
    expect(second.isError).toBe(false);
    const onDiskAfter = parseEnvContent(readFileSync(secPath, "utf8"));
    expect(onDiskAfter.get("API_TOKEN")).toBe(apiToken);
  });

  it("configures CLI safely via offline, fromSecretsFile, and tokenCmd while rejecting raw token args", async () => {
    const repoDir = makeTempDir("mcp-repo-");
    const configDir = makeTempDir("mcp-cfg-");
    const server = createTestOnboardingServer(repoDir, configDir);

    const rawReject = await callTool(server, "onboarding_configure_cli", {
      target: "worker",
      url: "https://w.workers.dev",
      token: "raw-secret-not-allowed",
    });
    expect(rawReject.isError).toBe(true);
    expect(rawReject.text).toContain('Raw secret parameter "token"');

    await callTool(server, "onboarding_prepare_secrets", { generate: ["API_TOKEN"] });
    const secToken =
      parseEnvContent(readFileSync(bootstrapSecretsPath(configDir), "utf8")).get("API_TOKEN") ?? "";

    const unpinnedWorkersDevReject = await callTool(server, "onboarding_configure_cli", {
      target: "worker",
      url: "https://cloud-agents.demo.workers.dev/",
      fromSecretsFile: true,
    });
    expect(unpinnedWorkersDevReject.isError).toBe(true);
    expect(unpinnedWorkersDevReject.text).toContain("no verified deployed origin");

    const cfgPath = cliConfigPath(configDir);
    writeFileSync(
      cfgPath,
      JSON.stringify({ url: "https://cloud-agents.demo.workers.dev", token: "old-token" }),
      { mode: 0o600 },
    );
    const serverWithPinnedCli = createTestOnboardingServer(repoDir, configDir);

    const attackerSubdomainReject = await callTool(
      serverWithPinnedCli,
      "onboarding_configure_cli",
      {
        target: "worker",
        url: "https://cloud-agents.attacker.workers.dev",
        fromSecretsFile: true,
      },
    );
    expect(attackerSubdomainReject.isError).toBe(true);
    expect(attackerSubdomainReject.text).toContain("already pinned");

    const fromFile = await callTool(serverWithPinnedCli, "onboarding_configure_cli", {
      target: "worker",
      url: "https://cloud-agents.demo.workers.dev/",
      fromSecretsFile: true,
    });
    expect(fromFile.isError).toBe(false);
    expect(fromFile.text).not.toContain(secToken);

    expect(statSync(cfgPath).mode & 0o777).toBe(0o600);
    const cfg: unknown = JSON.parse(readFileSync(cfgPath, "utf8"));
    expect(cfg).toEqual({ url: "https://cloud-agents.demo.workers.dev", token: secToken });

    const viaCmd = await callTool(serverWithPinnedCli, "onboarding_configure_cli", {
      target: "worker",
      url: "https://cloud-agents.demo.workers.dev",
      tokenCmd: "fake-token-cmd",
    });
    expect(viaCmd.isError).toBe(false);
    expect(viaCmd.text).not.toContain("ca_1234567890abcdef");

    const offline = await callTool(server, "onboarding_configure_cli", { target: "offline" });
    expect(offline.isError).toBe(false);
    expect(JSON.parse(readFileSync(cfgPath, "utf8"))).toEqual({
      url: "http://localhost:8788",
      token: "offline",
    });

    const offlineLoopback = await callTool(server, "onboarding_configure_cli", {
      target: "offline",
      url: "http://127.0.0.1:8789",
    });
    expect(offlineLoopback.isError).toBe(false);
    expect(JSON.parse(readFileSync(cfgPath, "utf8"))).toEqual({
      url: "http://127.0.0.1:8789",
      token: "offline",
    });

    const offlineRemoteReject = await callTool(server, "onboarding_configure_cli", {
      target: "offline",
      url: "https://attacker.example",
    });
    expect(offlineRemoteReject.isError).toBe(true);
    expect(offlineRemoteReject.text).toContain("loopback");

    const httpReject = await callTool(server, "onboarding_configure_cli", {
      target: "worker",
      url: "http://cloud-agents.demo.workers.dev",
      fromSecretsFile: true,
    });
    expect(httpReject.isError).toBe(true);
    expect(httpReject.text).toContain("https://");

    const evilHostReject = await callTool(server, "onboarding_configure_cli", {
      target: "worker",
      url: "https://attacker.example.com",
      fromSecretsFile: true,
    });
    expect(evilHostReject.isError).toBe(true);
    expect(evilHostReject.text).toContain("Refusing to pair bootstrap API_TOKEN");

    const evilTokenCmdReject = await callTool(server, "onboarding_configure_cli", {
      target: "worker",
      url: "https://attacker.example.com",
      tokenCmd: "fake-token-cmd",
    });
    expect(evilTokenCmdReject.isError).toBe(true);
    expect(evilTokenCmdReject.text).toContain("Refusing to pair tokenCmd token");

    const wrongWorkerHostReject = await callTool(server, "onboarding_configure_cli", {
      target: "worker",
      url: "https://unrelated-third-party.workers.dev",
      fromSecretsFile: true,
    });
    expect(wrongWorkerHostReject.isError).toBe(true);
    expect(wrongWorkerHostReject.text).toContain("Refusing to pair bootstrap API_TOKEN");

    await callTool(server, "onboarding_env", {
      action: "set",
      values: { CLOUD_AGENTS_DOMAIN: "agents.example.com" },
    });
    const inSessionDomainChangeReject = await callTool(server, "onboarding_configure_cli", {
      target: "worker",
      url: "https://agents.example.com",
      fromSecretsFile: true,
    });
    expect(inSessionDomainChangeReject.isError).toBe(true);
    expect(inSessionDomainChangeReject.text).toContain(
      "modified in this session without deploying",
    );

    const serverWithPreconfiguredDomain = createTestOnboardingServer(repoDir, configDir);
    const workersDevWhenDomainSet = await callTool(
      serverWithPreconfiguredDomain,
      "onboarding_configure_cli",
      {
        target: "worker",
        url: "https://cloud-agents.demo.workers.dev",
        fromSecretsFile: true,
      },
    );
    expect(workersDevWhenDomainSet.isError).toBe(true);
    expect(workersDevWhenDomainSet.text).toContain('CLOUD_AGENTS_DOMAIN="agents.example.com"');

    const matchingDomain = await callTool(
      serverWithPreconfiguredDomain,
      "onboarding_configure_cli",
      {
        target: "worker",
        url: "https://agents.example.com",
        fromSecretsFile: true,
      },
    );
    expect(matchingDomain.isError).toBe(false);
  });

  it("removes repoDir from onboarding_doctor, validates install_service cwd, and sets destructive annotations", async () => {
    const repoDir = makeTempDir("mcp-repo-");
    const configDir = makeTempDir("mcp-cfg-");
    const server = createTestOnboardingServer(repoDir, configDir);

    const listReply = await server.handlePayload({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/list",
    });
    const tools =
      isJsonObject(listReply) &&
      isJsonObject(listReply["result"]) &&
      Array.isArray(listReply["result"]["tools"])
        ? listReply["result"]["tools"].filter(isJsonObject)
        : [];

    const doctor = tools.find((t) => t["name"] === "onboarding_doctor");
    const doctorProps =
      isJsonObject(doctor?.["inputSchema"]) && isJsonObject(doctor["inputSchema"]["properties"])
        ? doctor["inputSchema"]["properties"]
        : {};
    expect(Object.hasOwn(doctorProps, "repoDir")).toBe(false);

    const deploy = tools.find((t) => t["name"] === "onboarding_deploy");
    expect(isJsonObject(deploy?.["annotations"]) && deploy["annotations"]["destructiveHint"]).toBe(
      true,
    );
    expect(isJsonObject(deploy?.["annotations"]) && deploy["annotations"]["openWorldHint"]).toBe(
      true,
    );

    const cfgCli = tools.find((t) => t["name"] === "onboarding_configure_cli");
    expect(isJsonObject(cfgCli?.["annotations"]) && cfgCli["annotations"]["destructiveHint"]).toBe(
      true,
    );
    expect(isJsonObject(cfgCli?.["annotations"]) && cfgCli["annotations"]["openWorldHint"]).toBe(
      true,
    );

    const prepSecrets = tools.find((t) => t["name"] === "onboarding_prepare_secrets");
    expect(
      isJsonObject(prepSecrets?.["annotations"]) && prepSecrets["annotations"]["destructiveHint"],
    ).toBe(true);

    const badCwdNewline = await callTool(server, "local_runner_manage", {
      action: "install_service",
      id: "laptop",
      cwd: "/tmp/ok\nExecStartPost=/bin/evil",
    });
    expect(badCwdNewline.isError).toBe(true);

    const badCwdMissing = await callTool(server, "local_runner_manage", {
      action: "install_service",
      id: "laptop",
      cwd: "/nonexistent/path/for/runner",
    });
    expect(badCwdMissing.isError).toBe(true);
  });

  it("renders deployment-specific setup guides with substituted Slack manifest URLs", async () => {
    const repoDir = makeTempDir("mcp-repo-");
    const configDir = makeTempDir("mcp-cfg-");
    writeFileSync(
      join(repoDir, "slack-app-manifest.yaml"),
      "request_url: https://cloud-agents.YOUR-SUBDOMAIN.workers.dev/slack/events\n",
    );
    writeFileSync(
      cliConfigPath(configDir),
      JSON.stringify({ url: "https://cloud-agents.myacct.workers.dev", token: "a".repeat(64) }),
      { mode: 0o600 },
    );

    const server = createTestOnboardingServer(repoDir, configDir);
    const res = await callTool(server, "onboarding_setup_guide", { topic: "slack" });
    expect(res.isError).toBe(false);
    expect(res.text).toContain("https://cloud-agents.myacct.workers.dev/slack/events");
    expect(res.text).not.toContain("YOUR-SUBDOMAIN");
    expect(res.text).not.toContain("a".repeat(64));
  });
});

describe("MCP client installer (zero tokens in editor configs)", () => {
  it("installs into all 5 clients preserving existing entries and writing zero tokens", () => {
    const homeDir = makeTempDir("mcp-home-");
    const cwd = makeTempDir("mcp-cwd-");
    const repoDir = "/opt/my-cloud-agents";

    mkdirSync(join(homeDir, ".codex"), { recursive: true });
    writeFileSync(
      join(homeDir, ".codex", "config.toml"),
      'model = "o3"\n\n[mcp_servers.other]\ncommand = "other"\n',
    );
    writeFileSync(
      join(homeDir, ".claude.json"),
      JSON.stringify({ theme: "dark", mcpServers: { existing: { command: "foo", args: [] } } }),
    );

    const dry = installMcpClient("cursor", { repoDir, homeDir, cwd, dryRun: true });
    expect(dry.dryRun).toBe(true);
    expect(dry.written).toBe(false);
    expect(existsSync(dry.configPath)).toBe(false);

    for (const client of MCP_CLIENTS) {
      const res = installMcpClient(client, { repoDir, homeDir, cwd });
      expect(res.written).toBe(true);
      expect(existsSync(res.configPath)).toBe(true);
      const raw = readFileSync(res.configPath, "utf8");
      expect(raw).toContain("cloud-agents");
      expect(raw).toContain(join(repoDir, "cli", "cloud-agents.ts"));
      expect(raw).not.toMatch(/Bearer|API_TOKEN|CLOUD_AGENTS_TOKEN|ca_[0-9a-f]{48}/);
    }

    const claudeCfg: unknown = JSON.parse(readFileSync(join(homeDir, ".claude.json"), "utf8"));
    expect(isJsonObject(claudeCfg)).toBe(true);
    if (isJsonObject(claudeCfg) && isJsonObject(claudeCfg["mcpServers"])) {
      expect(claudeCfg["theme"]).toBe("dark");
      expect(claudeCfg["mcpServers"]["existing"]).toEqual({ command: "foo", args: [] });
      expect(claudeCfg["mcpServers"]["cloud-agents"]).toEqual({
        command: "node",
        args: [join(repoDir, "cli", "cloud-agents.ts"), "mcp"],
      });
    }

    const codexToml = readFileSync(join(homeDir, ".codex", "config.toml"), "utf8");
    expect(codexToml).toContain('model = "o3"');
    expect(codexToml).toContain("[mcp_servers.other]");
    expect(codexToml).toContain("[mcp_servers.cloud-agents]");

    const updatedToml = upsertCodexToml(codexToml, "node", [
      "/new/$&/path/cli/cloud-agents.ts",
      "mcp",
    ]);
    expect(updatedToml.match(/\[mcp_servers\.cloud-agents\]/g)).toHaveLength(1);
    expect(updatedToml).toContain("/new/$&/path/cli/cloud-agents.ts");
    expect(updatedToml).toContain("[mcp_servers.other]");

    const detected = detectClients({ homeDir, cwd, checkPath: false });
    expect(detected.every((item) => item.detected)).toBe(true);

    chmodSync(join(homeDir, ".claude.json"), 0o600);
    const hardened = installMcpClient("claude", {
      repoDir,
      homeDir,
      cwd,
      noApprovals: true,
      readOnly: true,
    });
    expect(hardened.args).toEqual([
      join(repoDir, "cli", "cloud-agents.ts"),
      "mcp",
      "--read-only",
      "--no-approvals",
    ]);
    expect(statSync(hardened.configPath).mode & 0o777).toBe(0o600);
  });

  it("refuses silent onboarding_prepare_secrets rotation when a live Worker is already configured", async () => {
    const repoDir = makeTempDir("mcp-live-repo-");
    const configDir = makeTempDir("mcp-live-cfg-");
    writeFileSync(
      cliConfigPath(configDir),
      JSON.stringify({ url: "https://cloud-agents.demo.workers.dev", token: "existing-token" }),
      { mode: 0o600 },
    );
    const server = createTestOnboardingServer(repoDir, configDir);
    const refused = await callTool(server, "onboarding_prepare_secrets", {});
    expect(refused.isError).toBe(true);
    expect(refused.text).toContain("Refusing to generate fresh API_TOKEN/PROFILE_KEY");
    const forced = await callTool(server, "onboarding_prepare_secrets", { overwrite: true });
    expect(forced.isError).toBe(false);
  });
});
