import type { JsonObject } from "@earendil-works/pi-durable";
import { isJsonObject, parseJsonObject } from "../src/parse.ts";

const ORIGIN = "https://mcp.mail.superhuman.com";
const ACCESS_TOKEN = "offline-superhuman";

const TOOLS: Array<JsonObject> = [
  {
    name: "list_threads",
    description: "List email threads",
    inputSchema: { type: "object", properties: {} },
    annotations: { readOnlyHint: true },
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
];

let sent = 0;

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

function answerMcp(message: unknown): Response {
  if (!isJsonObject(message) || message["id"] === undefined) {
    return new Response(null, { status: 202 });
  }
  const params = isJsonObject(message["params"]) ? message["params"] : {};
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
      const text =
        params["name"] === "send_email" ? `Sent email ${++sent} to ${String(args["to"])}` : "[]";
      return { content: [{ type: "text", text }] };
    }
    default:
      return undefined;
  }
}
