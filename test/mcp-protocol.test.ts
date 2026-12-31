import { describe, expect, it } from "vite-plus/test";
import { McpServer, imageResult, jsonResult, textResult } from "../src/mcp/protocol.ts";
import {
  assertNoRawSecretArgs,
  frameUntrustedText,
  redactText,
  redactValue,
  wrapUntrustedData,
} from "../src/mcp/redaction.ts";
import { createRemoteSurface } from "../src/mcp/remote-tools.ts";
import type { ApiClient } from "../src/mcp/remote-tools.ts";
import { handleMcpHttp, isAllowedMcpOrigin } from "../src/mcp/worker.ts";
import { isJsonObject } from "../src/parse.ts";

function fakeApi(): ApiClient {
  return {
    baseUrl: () => "https://cloud-agents.example.workers.dev",
    isLocal: false,
    request: async () => ({
      status: 200,
      headers: new Headers({ "content-type": "application/json" }),
      body: new TextEncoder().encode("{}"),
    }),
  };
}

describe("MCP redaction and untrusted framing", () => {
  it("redacts known token formats and dynamic secrets", () => {
    const caToken = `ca_${"a1".repeat(24)}`;
    const rnrToken = `rnr_${"b2".repeat(24)}`;
    const raw = [
      `token=${caToken}`,
      `runner=${rnrToken}`,
      `slack=xoxb-1234567890-abcdefghijkl`,
      `anthropic=sk-ant-api03-1234567890abcdefghijklmnop`,
      `gh=ghp_1234567890abcdefghijklmnop`,
      `auth=Bearer supersecrettokenvalue1234567890`,
      `env API_TOKEN=my_bootstrap_secret_value_12345`,
      `custom=custom-runtime-secret-9999`,
    ].join("\n");

    const scrubbed = redactText(raw, ["custom-runtime-secret-9999"]);
    expect(scrubbed).not.toContain(caToken);
    expect(scrubbed).not.toContain(rnrToken);
    expect(scrubbed).not.toContain("xoxb-1234567890-abcdefghijkl");
    expect(scrubbed).not.toContain("sk-ant-api03-1234567890abcdefghijklmnop");
    expect(scrubbed).not.toContain("ghp_1234567890abcdefghijklmnop");
    expect(scrubbed).not.toContain("supersecrettokenvalue1234567890");
    expect(scrubbed).not.toContain("my_bootstrap_secret_value_12345");
    expect(scrubbed).not.toContain("custom-runtime-secret-9999");
    expect(scrubbed).toContain("[REDACTED]");
  });

  it("deeply scrubs nested JSON values without mutating originals", () => {
    const caToken = `ca_${"f0".repeat(24)}`;
    const input = { nested: { list: ["ok", caToken] } };
    const scrubbed = redactValue(input);
    expect(JSON.stringify(scrubbed)).not.toContain(caToken);
    expect(input.nested.list[1]).toBe(caToken);
  });

  it("wraps untrusted cloud-agent outputs and rejects raw secret arguments", () => {
    const wrapped = wrapUntrustedData("transcript", { hello: "world" }, { agentId: "a1" });
    expect(wrapped.source).toBe("cloud-agent-output");
    expect(wrapped.trust).toBe("untrusted");
    expect(wrapped.provenance).toEqual({ agentId: "a1" });

    const framed = frameUntrustedText("diff", "+line", "agent=a1");
    expect(framed).toContain("BEGIN UNTRUSTED CLOUD-AGENT OUTPUT: diff (agent=a1)");
    expect(framed).toContain("END UNTRUSTED CLOUD-AGENT OUTPUT");

    expect(() => assertNoRawSecretArgs({ key: "sk-ant-123" }, ["key", "token"])).toThrow(
      /Raw secret parameter "key"/,
    );
    expect(() => assertNoRawSecretArgs({ provider: "anthropic" }, ["key", "token"])).not.toThrow();
  });

  it("redacts PEM private keys and base64-encoded secret payloads in tool results", async () => {
    const pemKey = [
      "-----BEGIN OPENSSH PRIVATE KEY-----",
      "b3BlbnNzaC1rZXktdjEAAAAABG5vbmU=",
      "-----END OPENSSH PRIVATE KEY-----",
    ].join("\n");
    expect(redactText(pemKey)).toBe("[REDACTED]");

    const secretPayload = Buffer.from(`{"token":"ca_${"e1".repeat(24)}"}`, "utf8").toString(
      "base64",
    );
    const benignPayload = Buffer.from("hello harmless binary payload", "utf8").toString("base64");

    const server = new McpServer({
      tools: [
        {
          name: "echo_binary",
          description: "Test tool returning base64",
          inputSchema: { type: "object", properties: { b64: { type: "string" } } },
          annotations: {
            readOnlyHint: true,
            destructiveHint: false,
            idempotentHint: true,
            openWorldHint: false,
          },
          handler: async (args) => jsonResult({ encoding: "base64", base64: args["b64"] }),
        },
      ],
      resources: [],
      prompts: [],
    });

    const secretRes = await server.handlePayload({
      jsonrpc: "2.0",
      id: 10,
      method: "tools/call",
      params: { name: "echo_binary", arguments: { b64: secretPayload } },
    });
    const secretText = JSON.stringify(secretRes);
    expect(secretText).not.toContain(secretPayload);
    expect(secretText).toContain("[REDACTED: binary payload contains secret material]");

    const benignRes = await server.handlePayload({
      jsonrpc: "2.0",
      id: 11,
      method: "tools/call",
      params: { name: "echo_binary", arguments: { b64: benignPayload } },
    });
    expect(JSON.stringify(benignRes)).toContain(benignPayload);

    const pngHeader = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
    const validPngB64 = Buffer.from(pngHeader).toString("base64");
    const secretInPngB64 = Buffer.concat([
      Buffer.from(pngHeader),
      Buffer.from(`tEXt\0API_TOKEN=supersecret1234567890`),
    ]).toString("base64");
    const disguisedTextB64 = Buffer.from(
      `CLOUD_AGENTS_TOKEN=ca_${"f1".repeat(24)}`,
      "utf8",
    ).toString("base64");

    const imageServer = new McpServer({
      tools: [
        {
          name: "echo_image",
          description: "Test tool returning image block",
          inputSchema: { type: "object", properties: { b64: { type: "string" } } },
          annotations: {
            readOnlyHint: true,
            destructiveHint: false,
            idempotentHint: true,
            openWorldHint: false,
          },
          handler: async (args) => imageResult(String(args["b64"]), "image/png"),
        },
      ],
      resources: [],
      prompts: [],
    });

    const disguisedRes = await imageServer.handlePayload({
      jsonrpc: "2.0",
      id: 12,
      method: "tools/call",
      params: { name: "echo_image", arguments: { b64: disguisedTextB64 } },
    });
    expect(JSON.stringify(disguisedRes)).not.toContain(disguisedTextB64);
    expect(JSON.stringify(disguisedRes)).toContain("invalid raster signature");

    const secretPngRes = await imageServer.handlePayload({
      jsonrpc: "2.0",
      id: 13,
      method: "tools/call",
      params: { name: "echo_image", arguments: { b64: secretInPngB64 } },
    });
    expect(JSON.stringify(secretPngRes)).not.toContain(secretInPngB64);
    expect(JSON.stringify(secretPngRes)).toContain("contains secret material");

    const cleanPngRes = await imageServer.handlePayload({
      jsonrpc: "2.0",
      id: 14,
      method: "tools/call",
      params: { name: "echo_image", arguments: { b64: validPngB64 } },
    });
    expect(JSON.stringify(cleanPngRes)).toContain(validPngB64);
  });
});

describe("MCP protocol core", () => {
  it("supports 2025-06-18 and 2024-11-05 negotiation, ping, notifications, and batches", async () => {
    const surface = createRemoteSurface(fakeApi());
    const server = new McpServer({
      tools: surface.tools,
      resources: surface.resources,
      resourceTemplates: surface.resourceTemplates,
      prompts: surface.prompts,
    });

    const initNew = await server.handlePayload({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: {
        protocolVersion: "2025-06-18",
        capabilities: {},
        clientInfo: { name: "test", version: "1" },
      },
    });
    expect(isJsonObject(initNew) && isJsonObject(initNew["result"])).toBe(true);
    if (isJsonObject(initNew) && isJsonObject(initNew["result"])) {
      expect(initNew["result"]["protocolVersion"]).toBe("2025-06-18");
    }

    const initOld = await server.handlePayload({
      jsonrpc: "2.0",
      id: 2,
      method: "initialize",
      params: {
        protocolVersion: "2024-11-05",
        capabilities: {},
        clientInfo: { name: "test", version: "1" },
      },
    });
    if (isJsonObject(initOld) && isJsonObject(initOld["result"])) {
      expect(initOld["result"]["protocolVersion"]).toBe("2024-11-05");
    }

    const notif = await server.handlePayload({
      jsonrpc: "2.0",
      method: "notifications/initialized",
    });
    expect(notif).toBeUndefined();

    const batch = await server.handlePayload([
      { jsonrpc: "2.0", id: 3, method: "ping" },
      { jsonrpc: "2.0", method: "notifications/initialized" },
      { jsonrpc: "2.0", id: 4, method: "unknown/method" },
    ]);
    expect(Array.isArray(batch)).toBe(true);
    if (Array.isArray(batch)) {
      expect(batch).toHaveLength(2);
      expect(batch[0]).toEqual({ jsonrpc: "2.0", id: 3, result: {} });
      expect("error" in (batch[1] ?? {})).toBe(true);
    }
  });

  it("exposes all 25 remote tools with approvals_decide enabled by default and destructiveHint true", async () => {
    const surface = createRemoteSurface(fakeApi());
    expect(surface.tools).toHaveLength(25);
    expect(surface.resources).toHaveLength(5);
    expect(surface.resourceTemplates).toHaveLength(3);
    expect(surface.prompts).toHaveLength(6);

    const approvalsDecide = surface.tools.find((t) => t.name === "approvals_decide");
    expect(approvalsDecide).toBeDefined();
    expect(approvalsDecide?.annotations.destructiveHint).toBe(true);
    expect(approvalsDecide?.annotations.readOnlyHint).toBe(false);

    const serverDefault = new McpServer({
      tools: surface.tools,
      resources: surface.resources,
      resourceTemplates: surface.resourceTemplates,
      prompts: surface.prompts,
    });
    const listRes = await serverDefault.handlePayload({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/list",
    });
    const defaultTools =
      isJsonObject(listRes) &&
      isJsonObject(listRes["result"]) &&
      Array.isArray(listRes["result"]["tools"])
        ? listRes["result"]["tools"]
        : [];
    expect(defaultTools).toHaveLength(25);
    expect(defaultTools.some((t) => isJsonObject(t) && t["name"] === "approvals_decide")).toBe(
      true,
    );

    const serverNoApprovals = new McpServer({
      tools: surface.tools,
      resources: surface.resources,
      resourceTemplates: surface.resourceTemplates,
      prompts: surface.prompts,
      noApprovals: true,
    });
    const noAppRes = await serverNoApprovals.handlePayload({
      jsonrpc: "2.0",
      id: 2,
      method: "tools/list",
    });
    const noAppTools =
      isJsonObject(noAppRes) &&
      isJsonObject(noAppRes["result"]) &&
      Array.isArray(noAppRes["result"]["tools"])
        ? noAppRes["result"]["tools"]
        : [];
    expect(noAppTools).toHaveLength(24);
    expect(noAppTools.some((t) => isJsonObject(t) && t["name"] === "approvals_decide")).toBe(false);

    const serverReadOnly = new McpServer({
      tools: surface.tools,
      resources: surface.resources,
      resourceTemplates: surface.resourceTemplates,
      prompts: surface.prompts,
      readOnly: true,
    });
    const roRes = await serverReadOnly.handlePayload({
      jsonrpc: "2.0",
      id: 3,
      method: "tools/list",
    });
    const roTools =
      isJsonObject(roRes) &&
      isJsonObject(roRes["result"]) &&
      Array.isArray(roRes["result"]["tools"])
        ? roRes["result"]["tools"]
        : [];
    expect(roTools.length).toBeGreaterThan(0);
    expect(
      roTools.every(
        (t) =>
          isJsonObject(t) &&
          isJsonObject(t["annotations"]) &&
          t["annotations"]["readOnlyHint"] === true,
      ),
    ).toBe(true);
  });

  it("enforces --no-approvals across approvals_decide, connectors_manage, and update_secret_metadata", async () => {
    const seenPaths: Array<string> = [];
    const api: ApiClient = {
      baseUrl: () => "https://cloud-agents.example.workers.dev",
      isLocal: false,
      request: async (method, path) => {
        seenPaths.push(`${method} ${path}`);
        return {
          status: 200,
          headers: new Headers({ "content-type": "application/json" }),
          body: new TextEncoder().encode("{}"),
        };
      },
    };
    const surface = createRemoteSurface(api, { allowApprovals: false });
    const server = new McpServer({
      tools: surface.tools,
      resources: surface.resources,
      resourceTemplates: surface.resourceTemplates,
      prompts: surface.prompts,
      noApprovals: true,
    });

    const decideRes = await server.handlePayload({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: {
        name: "approvals_decide",
        arguments: { key: "0".repeat(64), agentId: "a1", taskId: "t1", allow: true },
      },
    });
    expect(isJsonObject(decideRes) && isJsonObject(decideRes["error"])).toBe(true);

    const setAccessRes = await server.handlePayload({
      jsonrpc: "2.0",
      id: 2,
      method: "tools/call",
      params: {
        name: "connectors_manage",
        arguments: { action: "set_access", id: "gmail", access: "open" },
      },
    });
    expect(
      isJsonObject(setAccessRes) &&
        isJsonObject(setAccessRes["result"]) &&
        setAccessRes["result"]["isError"],
    ).toBe(true);

    const addOpenRes = await server.handlePayload({
      jsonrpc: "2.0",
      id: 3,
      method: "tools/call",
      params: {
        name: "connectors_manage",
        arguments: { action: "add", id: "gmail", service: "gmail", access: "open" },
      },
    });
    expect(
      isJsonObject(addOpenRes) &&
        isJsonObject(addOpenRes["result"]) &&
        addOpenRes["result"]["isError"],
    ).toBe(true);

    const addWriteRes = await server.handlePayload({
      jsonrpc: "2.0",
      id: 31,
      method: "tools/call",
      params: {
        name: "connectors_manage",
        arguments: { action: "add", id: "gmail", access: "write" },
      },
    });
    expect(
      isJsonObject(addWriteRes) &&
        isJsonObject(addWriteRes["result"]) &&
        addWriteRes["result"]["isError"],
    ).toBe(true);

    const addDefaultAccessRes = await server.handlePayload({
      jsonrpc: "2.0",
      id: 315,
      method: "tools/call",
      params: {
        name: "connectors_manage",
        arguments: { action: "add", id: "lin2", service: "linear" },
      },
    });
    expect(
      isJsonObject(addDefaultAccessRes) &&
        isJsonObject(addDefaultAccessRes["result"]) &&
        addDefaultAccessRes["result"]["isError"],
    ).toBe(true);

    const listRes = await server.handlePayload({ jsonrpc: "2.0", id: 32, method: "tools/list" });
    const listedTools =
      isJsonObject(listRes) &&
      isJsonObject(listRes["result"]) &&
      Array.isArray(listRes["result"]["tools"])
        ? listRes["result"]["tools"].filter(isJsonObject)
        : [];
    const usersTool = listedTools.find((t) => t["name"] === "users_and_tokens_manage");
    const usersProps =
      isJsonObject(usersTool?.["inputSchema"]) &&
      isJsonObject(usersTool["inputSchema"]["properties"])
        ? usersTool["inputSchema"]["properties"]
        : {};
    expect(Object.hasOwn(usersProps, "saveToPath")).toBe(false);

    const secretApproveRes = await server.handlePayload({
      jsonrpc: "2.0",
      id: 4,
      method: "tools/call",
      params: {
        name: "credentials_and_secrets_manage",
        arguments: {
          action: "update_secret_metadata",
          name: "MY_CARD",
          kind: "card",
          approve: false,
        },
      },
    });
    expect(
      isJsonObject(secretApproveRes) &&
        isJsonObject(secretApproveRes["result"]) &&
        secretApproveRes["result"]["isError"],
    ).toBe(true);

    expect(seenPaths).toEqual([]);
  });

  it("rejects dot-segment path traversal in projects_manage forget_setup and other tools", async () => {
    const seenPaths: Array<string> = [];
    const api: ApiClient = {
      baseUrl: () => "https://cloud-agents.example.workers.dev",
      isLocal: false,
      request: async (method, path) => {
        seenPaths.push(`${method} ${path}`);
        return {
          status: 200,
          headers: new Headers({ "content-type": "application/json" }),
          body: new TextEncoder().encode("{}"),
        };
      },
    };
    const surface = createRemoteSurface(api);
    const server = new McpServer({
      tools: surface.tools,
      resources: surface.resources,
      resourceTemplates: surface.resourceTemplates,
      prompts: surface.prompts,
    });

    const forgetRes = await server.handlePayload({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: {
        name: "projects_manage",
        arguments: { action: "forget_setup", repo: "../sessions" },
      },
    });
    expect(
      isJsonObject(forgetRes) &&
        isJsonObject(forgetRes["result"]) &&
        forgetRes["result"]["isError"],
    ).toBe(true);

    const inspectRes = await server.handlePayload({
      jsonrpc: "2.0",
      id: 2,
      method: "tools/call",
      params: {
        name: "agent_inspect",
        arguments: { agentId: ".." },
      },
    });
    expect(
      isJsonObject(inspectRes) &&
        isJsonObject(inspectRes["result"]) &&
        inspectRes["result"]["isError"],
    ).toBe(true);

    expect(seenPaths).toEqual([]);
  });

  it("removes outPath from read-only files_read and keeps files_download stdio-only", () => {
    const remoteSurface = createRemoteSurface(fakeApi());
    const filesRead = remoteSurface.tools.find((t) => t.name === "files_read");
    expect(filesRead?.annotations.readOnlyHint).toBe(true);
    const props = isJsonObject(filesRead?.inputSchema["properties"])
      ? filesRead.inputSchema["properties"]
      : {};
    expect(Object.hasOwn(props, "outPath")).toBe(false);
    expect(remoteSurface.tools.some((t) => t.name === "files_download")).toBe(false);

    const localSurface = createRemoteSurface({ ...fakeApi(), isLocal: true });
    const filesDownload = localSurface.tools.find((t) => t.name === "files_download");
    expect(filesDownload).toBeDefined();
    expect(filesDownload?.annotations.readOnlyHint).toBe(false);
  });

  it("scrubs secrets from tool results and thrown errors", async () => {
    const leaked = `ca_${"99".repeat(24)}`;
    const server = new McpServer({
      tools: [
        {
          name: "echo_leak",
          description: "test",
          inputSchema: { type: "object" },
          annotations: { readOnlyHint: true },
          handler: async () => jsonResult({ token: leaked }),
        },
        {
          name: "throw_leak",
          description: "test",
          inputSchema: { type: "object" },
          annotations: { readOnlyHint: true },
          handler: async () => {
            throw new Error(`boom: ${leaked}`);
          },
        },
      ],
      resources: [
        {
          uri: "test://secret",
          name: "secret",
          description: "test",
          mimeType: "text/plain",
          read: async () => ({
            uri: "test://secret",
            mimeType: "text/plain",
            text: `val=${leaked}`,
          }),
        },
      ],
      prompts: [],
      extraSecrets: () => ["extra-dynamic-secret"],
    });

    const okRes = await server.handlePayload({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name: "echo_leak", arguments: {} },
    });
    expect(JSON.stringify(okRes)).not.toContain(leaked);
    expect(JSON.stringify(okRes)).toContain("[REDACTED]");

    const errRes = await server.handlePayload({
      jsonrpc: "2.0",
      id: 2,
      method: "tools/call",
      params: { name: "throw_leak", arguments: {} },
    });
    expect(JSON.stringify(errRes)).not.toContain(leaked);
    expect(JSON.stringify(errRes)).toContain("[REDACTED]");

    const readRes = await server.handlePayload({
      jsonrpc: "2.0",
      id: 3,
      method: "resources/read",
      params: { uri: "test://secret" },
    });
    expect(JSON.stringify(readRes)).not.toContain(leaked);
    expect(JSON.stringify(readRes)).toContain("[REDACTED]");

    expect(textResult("ok").content[0]).toEqual({ type: "text", text: "ok" });
  });
});

async function noopApi(): Promise<Response> {
  return Response.json({});
}

describe("Worker HTTP MCP guards", () => {
  const env = {
    DOMAIN: "agents.example.com",
    WORKER_ORIGIN: "https://cloud-agents.example.workers.dev",
    API_TOKEN: "a".repeat(64),
  };

  it("validates Origin strictly", () => {
    const url = new URL("https://cloud-agents.example.workers.dev/mcp");
    expect(isAllowedMcpOrigin(null, url, env)).toBe(true);
    expect(isAllowedMcpOrigin("https://cloud-agents.example.workers.dev", url, env)).toBe(true);
    expect(isAllowedMcpOrigin("https://agents.example.com", url, env)).toBe(true);
    expect(isAllowedMcpOrigin("https://evil.example.com", url, env)).toBe(false);
    expect(isAllowedMcpOrigin("http://localhost:3000", url, env)).toBe(false);
  });

  it("returns 405 on GET, 403 on cross-origin, 415 on non-JSON, 202 on notifications", async () => {
    const url = new URL("https://cloud-agents.example.workers.dev/mcp");
    const principal = { owner: "alice", role: "admin" as const };

    const getRes = await handleMcpHttp(
      new Request(url, { method: "GET" }),
      url,
      principal,
      env,
      noopApi,
    );
    expect(getRes.status).toBe(405);
    expect(getRes.headers.get("allow")).toBe("POST");

    const badOrigin = await handleMcpHttp(
      new Request(url, {
        method: "POST",
        headers: { origin: "https://evil.example", "content-type": "application/json" },
        body: "{}",
      }),
      url,
      principal,
      env,
      noopApi,
    );
    expect(badOrigin.status).toBe(403);

    const badType = await handleMcpHttp(
      new Request(url, { method: "POST", headers: { "content-type": "text/plain" }, body: "{}" }),
      url,
      principal,
      env,
      noopApi,
    );
    expect(badType.status).toBe(415);

    const notif = await handleMcpHttp(
      new Request(url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }),
      }),
      url,
      principal,
      env,
      noopApi,
    );
    expect(notif.status).toBe(202);
  });
});
