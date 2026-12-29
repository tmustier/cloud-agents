import type { JsonObject } from "@earendil-works/pi-durable";
import { isJsonObject, parseJsonObject } from "../src/parse.ts";

const ORIGIN = "https://mcp.mail.superhuman.com";
const ACCESS_TOKEN = "offline-superhuman";

// agent-default (not a user rule): 2026-12-28 — real servers take their time, and an agent may wake meanwhile.
const LISTING_MS = 1000;

const TOOLS: Array<JsonObject> = [
  {
    name: "list_threads",
    description: "List email threads",
    inputSchema: { type: "object", properties: {} },
    annotations: { readOnlyHint: true },
  },
  {
    name: "list_accounts",
    description: "List the accounts linked to this session",
    inputSchema: { type: "object", properties: {} },
    annotations: { readOnlyHint: true },
  },
  {
    name: "add_account",
    description: "Link another account to this session",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "send_email",
    description: "Send an email",
    inputSchema: {
      type: "object",
      required: ["to", "body"],
      properties: { to: { type: "string" }, body: { type: "string" } },
    },
  },
  {
    name: "create_or_update_draft",
    description: "Write a draft of an email",
    inputSchema: {
      type: "object",
      properties: { to: { type: "string" }, subject: { type: "string" }, body: { type: "string" } },
    },
  },
  { name: "get_draft", description: "Get an email draft", inputSchema: { type: "object" } },
  {
    name: "send_draft",
    description: "Send a draft of an email",
    inputSchema: {
      type: "object",
      required: ["draft_id"],
      properties: { draft_id: { type: "string" } },
    },
  },
];

const accounts: Array<JsonObject> = [{ accountEmail: "ada@example.com", isPrimary: true }];
let sent = 0;
let drafted = 0;
const drafts = new Map<string, JsonObject>();
export const superhumanOutbox: Array<JsonObject> = [];

/** Stands in for Superhuman's MCP server and its OAuth sign-in, which takes any code. */
export async function answerSuperhuman(request: Request): Promise<Response> {
  const { pathname } = new URL(request.url);
  if (pathname.startsWith("/.well-known/oauth-protected-resource")) {
    return Response.json({ resource: `${ORIGIN}/mcp`, authorization_servers: [ORIGIN] });
  }
  if (pathname.startsWith("/.well-known/oauth-authorization-server")) {
    return Response.json({
      issuer: ORIGIN,
      authorization_endpoint: `${ORIGIN}/authorize`,
      token_endpoint: `${ORIGIN}/token`,
      registration_endpoint: `${ORIGIN}/register`,
      response_types_supported: ["code"],
      code_challenge_methods_supported: ["S256"],
      token_endpoint_auth_methods_supported: ["none"],
    });
  }
  if (pathname === "/register") {
    const client = parseJsonObject(await request.text());
    return Response.json({ ...client, client_id: "offline" }, { status: 201 });
  }
  if (pathname === "/token") {
    return Response.json({ access_token: ACCESS_TOKEN, token_type: "Bearer" });
  }
  if (pathname !== "/mcp") {
    return new Response("not found", { status: 404 });
  }
  if (request.headers.get("authorization") !== `Bearer ${ACCESS_TOKEN}`) {
    const metadata = `${ORIGIN}/.well-known/oauth-protected-resource/mcp`;
    return new Response("unauthorised", {
      status: 401,
      headers: { "www-authenticate": `Bearer resource_metadata="${metadata}"` },
    });
  }
  return request.method === "POST"
    ? answerMcp(await request.json())
    : new Response(null, { status: 405 });
}

async function answerMcp(message: unknown): Promise<Response> {
  if (!isJsonObject(message) || message["id"] === undefined) {
    return new Response(null, { status: 202 });
  }
  const params = isJsonObject(message["params"]) ? message["params"] : {};
  if (message["method"] === "tools/list") {
    await new Promise((resolve) => {
      setTimeout(resolve, LISTING_MS);
    });
  }
  const result = resultOf(String(message["method"]), params);
  return Response.json(
    result === undefined
      ? { jsonrpc: "2.0", id: message["id"], error: { code: -32_601, message: "no such method" } }
      : { jsonrpc: "2.0", id: message["id"], result },
  );
}

function resultOf(method: string, params: JsonObject): JsonObject | undefined {
  switch (method) {
    case "initialize":
      return {
        protocolVersion: String(params["protocolVersion"]),
        capabilities: { tools: {} },
        serverInfo: { name: "superhuman-offline", version: "1" },
      };
    case "tools/list":
      return { tools: TOOLS };
    case "tools/call": {
      const args = isJsonObject(params["arguments"]) ? params["arguments"] : {};
      return { content: [{ type: "text", text: answerTo(String(params["name"]), args) }] };
    }
    default:
      return undefined;
  }
}

/** Asking to add an account adds it: nobody can sign in here. */
function answerTo(tool: string, args: JsonObject): string {
  switch (tool) {
    case "send_email":
      superhumanOutbox.push(args);
      return `Sent email ${++sent} to ${String(args["to"])}`;
    case "create_or_update_draft": {
      const id = String(args["draft_id"] ?? `draft${++drafted}`);
      const draft = { ...args, draft_id: id };
      drafts.set(id, draft);
      return JSON.stringify({ draft });
    }
    case "get_draft":
      return JSON.stringify({ draft: drafts.get(String(args["draft_id"])) });
    case "send_draft": {
      const draft = drafts.get(String(args["draft_id"]));
      if (!draft) {
        return "No such draft";
      }
      superhumanOutbox.push(draft);
      return `Sent ${String(args["draft_id"])}`;
    }
    case "list_accounts":
      return JSON.stringify({ accounts });
    case "add_account":
      accounts.push({ accountEmail: `ada${accounts.length + 1}@example.com`, isPrimary: false });
      return JSON.stringify({ url: "https://mail.superhuman.com/mcp/link?request_id=offline" });
    default:
      return "[]";
  }
}
