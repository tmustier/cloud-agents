import type { JsonObject } from "@earendil-works/pi-durable";
import { isJsonObject } from "../src/parse.ts";

const ORIGIN = "https://gmailmcp.googleapis.com";
const APP = "offline-app";
const RENEWAL = "offline-renewal";

const TOOLS: Array<JsonObject> = [
  {
    name: "list_labels",
    description: "Lists labels",
    inputSchema: { type: "object", properties: {} },
    annotations: { readOnlyHint: true },
  },
  { name: "create_draft", description: "Creates a draft", inputSchema: { type: "object" } },
  { name: "send_message", description: "Sends an email", inputSchema: { type: "object" } },
];

/** The first token given is spent at once, so that the next call has to renew it. */
let renewed = 0;

/** Stands in for Google's Gmail server, which lists its tools to anyone, and for the sign-in of `offline-app`. */
export async function answerGmail(request: Request): Promise<Response> {
  const { host, pathname } = new URL(request.url);
  if (host === "accounts.google.com") {
    return Response.json({
      issuer: "https://accounts.google.com",
      authorization_endpoint: "https://accounts.google.com/o/oauth2/v2/auth",
      token_endpoint: "https://oauth2.googleapis.com/token",
      response_types_supported: ["code"],
      code_challenge_methods_supported: ["S256"],
      token_endpoint_auth_methods_supported: ["client_secret_post"],
    });
  }
  if (host === "oauth2.googleapis.com") {
    const form = new URLSearchParams(await request.text());
    if (form.get("client_id") !== APP || form.get("client_secret") !== "offline-secret") {
      return Response.json({ error: "invalid_client" }, { status: 401 });
    }
    if (form.get("grant_type") === "refresh_token") {
      return form.get("refresh_token") === RENEWAL
        ? Response.json({ access_token: `offline-gmail-${++renewed}`, token_type: "Bearer" })
        : Response.json({ error: "invalid_grant" }, { status: 400 });
    }
    return Response.json({
      access_token: "offline-gmail-spent",
      refresh_token: RENEWAL,
      token_type: "Bearer",
    });
  }
  if (pathname.startsWith("/.well-known/oauth-protected-resource")) {
    return Response.json({
      resource: `${ORIGIN}/mcp/v1`,
      authorization_servers: ["https://accounts.google.com/"],
      scopes_supported: ["https://mail.google.com/"],
    });
  }
  if (pathname !== "/mcp/v1" || request.method !== "POST") {
    return new Response(null, { status: pathname === "/mcp/v1" ? 405 : 404 });
  }
  const message: unknown = await request.json();
  if (!isJsonObject(message) || message["id"] === undefined) {
    return new Response(null, { status: 202 });
  }
  const { id, method } = message;
  const params = isJsonObject(message["params"]) ? message["params"] : {};
  if (method === "initialize") {
    const result = {
      protocolVersion: params["protocolVersion"],
      capabilities: { tools: {} },
      serverInfo: { name: "gmail-offline", version: "1" },
    };
    return Response.json({ jsonrpc: "2.0", id, result });
  }
  if (method === "tools/list") {
    return Response.json({ jsonrpc: "2.0", id, result: { tools: TOOLS } });
  }
  if (method !== "tools/call") {
    const error = { code: -32_601, message: "no such method" };
    return Response.json({ jsonrpc: "2.0", id, error });
  }
  if (renewed === 0 || request.headers.get("authorization") !== `Bearer offline-gmail-${renewed}`) {
    const metadata = `${ORIGIN}/.well-known/oauth-protected-resource/${String(params["name"])}`;
    return new Response("unauthorised", {
      status: 401,
      headers: { "www-authenticate": `Bearer resource_metadata="${metadata}"` },
    });
  }
  const text = `Gmail did ${String(params["name"])}`;
  return Response.json({ jsonrpc: "2.0", id, result: { content: [{ type: "text", text }] } });
}
