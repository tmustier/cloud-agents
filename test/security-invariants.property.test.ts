import "./node-worker.ts";
import { describe, expect, it } from "vite-plus/test";
import { createOnboardingSurface } from "../cli/mcp-onboarding.ts";
import { McpServer } from "../src/mcp/protocol.ts";
import type { JsonRpcResponse } from "../src/mcp/protocol.ts";
import { createRemoteSurface } from "../src/mcp/remote-tools.ts";
import type { ApiClient } from "../src/mcp/remote-tools.ts";
import { isJsonObject } from "../src/parse.ts";
import { readAttachment } from "../src/runner.ts";
import type { AgentAttachment, DaemonAttachment } from "../src/runner.ts";
import { webRefusal, webRequest } from "../src/web.ts";
import { fc } from "./property.ts";

const dummyApi: ApiClient = {
  baseUrl: () => "https://agents.example",
  isLocal: true,
  request: async () => ({
    status: 200,
    ok: true,
    headers: new Headers(),
    body: new Uint8Array(),
    json: {},
  }),
};

const MUTATING_TOOL_NAME =
  /(?:^|_)(?:create|delete|revoke|stop|write|send|put|set|update|deploy|manage|decide|approve|pair|install|prepare|configure|upload|restart|abort|archive|restore|compact|start|message|rename|pin|share|remove|run)(?:$|_)/i;

const READ_ONLY_EXCEPTIONS = new Set([
  "onboarding_check_prereqs",
  "onboarding_status",
  "agent_status",
  "agent_transcript",
  "agent_changes",
  "agent_files",
]);

function listedToolNames(
  response: JsonRpcResponse | Array<JsonRpcResponse> | undefined,
): Set<string> {
  if (
    response === undefined ||
    Array.isArray(response) ||
    !("result" in response) ||
    !isJsonObject(response.result)
  ) {
    throw new Error("Expected JSON-RPC result from tools/list");
  }
  const tools = response.result["tools"];
  if (!Array.isArray(tools)) {
    throw new Error("Expected tools array from tools/list");
  }
  const names = new Set<string>();
  for (const item of tools) {
    if (isJsonObject(item) && typeof item["name"] === "string") {
      names.add(item["name"]);
    }
  }
  return names;
}

describe("exhaustive security invariants", () => {
  it("classifies every MCP tool explicitly and enforces --read-only and --no-approvals", async () => {
    const remote = createRemoteSurface(dummyApi);
    const onboarding = createOnboardingSurface({
      repoDir: "/tmp/nonexistent-repo",
      configDir: "/tmp/nonexistent-config",
      api: dummyApi,
    });
    const allTools = [...onboarding.tools, ...remote.tools];
    expect(allTools.length).toBeGreaterThan(20);

    for (const tool of allTools) {
      expect(typeof tool.annotations.readOnlyHint, `${tool.name} readOnlyHint`).toBe("boolean");
      if (
        tool.annotations.readOnlyHint === true &&
        !READ_ONLY_EXCEPTIONS.has(tool.name) &&
        MUTATING_TOOL_NAME.test(tool.name)
      ) {
        throw new Error(
          `MCP tool "${tool.name}" looks mutating by name but is marked readOnlyHint: true`,
        );
      }
      if (tool.isApprovalDecision === true) {
        expect(
          tool.annotations.readOnlyHint,
          `${tool.name} approval tool must not be read-only`,
        ).toBe(false);
      }
    }

    const roServer = new McpServer({
      tools: allTools,
      resources: [],
      prompts: [],
      readOnly: true,
    });
    const roList = await roServer.handleJsonText(
      JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    );
    const roNames = listedToolNames(roList);
    for (const tool of allTools) {
      expect(roNames.has(tool.name), `--read-only tools/list for ${tool.name}`).toBe(
        tool.annotations.readOnlyHint === true,
      );
    }

    const mutating = allTools.find((t) => t.annotations.readOnlyHint === false);
    expect(mutating).toBeDefined();
    if (mutating !== undefined) {
      const blocked = await roServer.handleJsonText(
        JSON.stringify({
          jsonrpc: "2.0",
          id: 2,
          method: "tools/call",
          params: { name: mutating.name, arguments: {} },
        }),
      );
      expect(blocked !== undefined && "error" in blocked).toBe(true);
    }

    const noApprovalServer = new McpServer({
      tools: allTools,
      resources: [],
      prompts: [],
      noApprovals: true,
    });
    const naList = await noApprovalServer.handleJsonText(
      JSON.stringify({ jsonrpc: "2.0", id: 3, method: "tools/list" }),
    );
    const naNames = listedToolNames(naList);
    for (const tool of allTools.filter((t) => t.isApprovalDecision === true)) {
      expect(naNames.has(tool.name), `--no-approvals must hide ${tool.name}`).toBe(false);
    }
  });

  it("round-trips every Runner daemon and agent WebSocket attachment field without dropping security fields", async () => {
    const phaseArb = fc.constantFrom("connecting" as const, "ready" as const, "closing" as const);
    const nonEmpty = fc.string({ minLength: 1, maxLength: 64 });

    const daemonArb = fc.record({
      role: fc.constant("daemon" as const),
      phase: phaseArb,
      epoch: fc.nat(10_000),
      owner: nonEmpty,
      runnerId: nonEmpty,
      connectedAt: fc.nat(1_000_000),
      heardAt: fc.nat(1_000_000),
      network: fc.boolean(),
      connect: fc.boolean(),
      isSteady: fc.boolean(),
      tokenHash: fc.option(nonEmpty, { nil: undefined }),
      checkAt: fc.option(fc.nat(1_000_000), { nil: undefined }),
    });

    await fc.assert(
      fc.property(daemonArb, (raw) => {
        const attachment: DaemonAttachment = {
          role: raw.role,
          phase: raw.phase,
          epoch: raw.epoch,
          owner: raw.owner,
          runnerId: raw.runnerId,
          connectedAt: raw.connectedAt,
          heardAt: raw.heardAt,
          helper: { kind: "unproven" },
          network: raw.network,
          connect: raw.connect,
          isSteady: raw.isSteady,
          ...(raw.tokenHash !== undefined && { tokenHash: raw.tokenHash }),
          ...(raw.checkAt !== undefined && { checkAt: raw.checkAt }),
        };
        const roundTripped = readAttachment({
          deserializeAttachment: () => structuredClone(attachment),
        });
        expect(roundTripped).toEqual(attachment);
      }),
    );

    const agentArb = fc.record({
      role: fc.constant("agent" as const),
      phase: phaseArb,
      epoch: fc.nat(10_000),
      sessionId: nonEmpty,
      token: nonEmpty,
      openSentAt: fc.option(fc.nat(1_000_000), { nil: undefined }),
    });

    await fc.assert(
      fc.property(agentArb, (raw) => {
        const attachment: AgentAttachment = {
          role: raw.role,
          phase: raw.phase,
          epoch: raw.epoch,
          sessionId: raw.sessionId,
          token: raw.token,
          ...(raw.openSentAt !== undefined && { openSentAt: raw.openSentAt }),
        };
        const roundTripped = readAttachment({
          deserializeAttachment: () => structuredClone(attachment),
        });
        expect(roundTripped).toEqual(attachment);
      }),
    );
  });

  it("blocks cross-site and unattributed GET requests on every side-effecting web route", async () => {
    const origin = "https://agents.example";
    const sideEffecting = [
      "/api/voice/voices",
      "/api/agents/agent-1/files",
      "/api/drafts/new?revision=",
      "/api/drafts/agent-1?revision=rev1",
    ];

    await fc.assert(
      fc.property(
        fc.constantFrom(...sideEffecting),
        fc.oneof(fc.constant(undefined), fc.constantFrom("cross-site", "same-site", "none")),
        fc.oneof(
          fc.constant(undefined),
          fc.constantFrom("https://evil.example", "null", "http://agents.example"),
        ),
        (path, secFetchSite, badOrigin) => {
          const url = new URL(path, origin);
          const web = webRequest(url, true);
          expect(web?.kind).toBe("api");
          if (web?.kind !== "api") {
            return;
          }
          const headers: Record<string, string> = {};
          if (secFetchSite !== undefined) {
            headers["sec-fetch-site"] = secFetchSite;
          }
          if (badOrigin !== undefined) {
            headers["origin"] = badOrigin;
          }
          expect(webRefusal(new Request(url, { method: "GET", headers }), web.url)).toBe(
            "sent from another site",
          );
          expect(
            webRefusal(
              new Request(url, { method: "GET", headers: { "sec-fetch-site": "same-origin" } }),
              web.url,
            ),
          ).toBeUndefined();
        },
      ),
    );
  });
});
