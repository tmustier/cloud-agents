import type { JsonObject } from "@earendil-works/pi-durable";
import { isJsonObject } from "./parse";

/**
 * Remote MCP server configuration and tool access policy.
 * - `read`: only read tools are offered.
 * - `write`: read tools and `free` tools run immediately; others wait for approval; `blocked` tools are omitted.
 * - `open`: every tool except `blocked` runs immediately.
 */
export type Connector = {
  readonly id: string;
  readonly url: string;
  readonly description: string;
  /** `client`: OAuth with a pre-registered client whose secret is uploaded via `connect --key-cmd`. */
  readonly auth: "oauth" | "bearer" | "client";
  readonly access: "read" | "write" | "open";
  readonly free?: ReadonlyArray<string>;
  readonly blocked?: ReadonlyArray<string>;
  readonly client?: { readonly id: string; readonly scope: string };
};

export type ConnectResult = { state: string; authUrl?: string; error?: string };

/** A connector as `GET /connectors` lists it. */
export type ConnectorStatusRow = {
  id: string;
  description: string;
  auth: Connector["auth"];
  access: Connector["access"];
  /** Its address, for a server the owner added. */
  added?: string;
  state: string;
  tools: number;
  offered: number;
  approval: number;
  authUrl?: string;
};

// agent-default (not a user rule): 2026-12-09 — connectors, access levels and the free/blocked lists below.
export const CONNECTORS: ReadonlyArray<Connector> = [
  {
    id: "linear",
    url: "https://mcp.linear.app/mcp",
    description: "Linear issues and projects",
    auth: "oauth",
    access: "open",
  },
  {
    id: "notion",
    url: "https://mcp.notion.com/mcp",
    description: "Notion pages and databases",
    auth: "oauth",
    access: "open",
  },
  {
    id: "granola",
    url: "https://mcp.granola.ai/mcp",
    description: "Granola meeting notes and transcripts",
    auth: "oauth",
    access: "open",
  },
  {
    id: "monaco",
    url: "https://mcp.monaco.com/mcp",
    description: "Monaco CRM: accounts, deals, contacts",
    auth: "bearer",
    access: "read",
  },
  {
    id: "superhuman",
    url: "https://mcp.mail.superhuman.com/mcp",
    description:
      "Superhuman email and calendar as the owner: read and draft; sending needs their approval",
    auth: "oauth",
    access: "write",
    free: [
      "create_or_update_draft",
      "discard_draft",
      "upload_attachment",
      "remove_attachment",
      "undo_send",
      "preview_comment",
      "preview_share_thread",
      "create_or_update_reminder",
      "discard_reminder",
    ],
    blocked: [
      "add_account",
      "remove_account",
      "set_default_account",
      "invite_teammate",
      "update_settings",
      "update_personalization",
    ],
  },
];

export function connectorById(id: string): Connector | undefined {
  return CONNECTORS.find((connector) => connector.id === id);
}

const ADDED_ID = /^[a-z][a-z0-9-]{1,30}$/;
/** What follows `/connectors/` in the API besides a connector's name. */
const API_WORDS: ReadonlySet<string> = new Set(["tools", "callback"]);
const AUTHS: ReadonlyArray<Connector["auth"]> = ["oauth", "bearer"];
const ACCESSES: ReadonlyArray<Connector["access"]> = ["read", "write", "open"];
// agent-default (not a user rule): 2026-12-26 — a server its owner added asks before it changes anything, unless they say otherwise.
const ADDED_ACCESS: Connector["access"] = "write";
// agent-default (not a user rule): 2026-12-26 — agents read a connector's description when they look for tools.
const MOST_DESCRIPTION = 200;

/**
 * Reads an MCP server an owner adds beside the ones above (`PUT /connectors/:id`): where it is, how to sign in to it
 * and what agents may do there. Throws an Error saying what is wrong.
 */
export function parseAddedConnector(id: string, body: unknown): Connector {
  if (!ADDED_ID.test(id)) {
    throw new Error("name it with 2 to 31 lower-case letters, digits and hyphens, a letter first");
  }
  if (connectorById(id) !== undefined || API_WORDS.has(id)) {
    throw new Error(`${id} is built in; pick another name`);
  }
  if (!isJsonObject(body) || typeof body["url"] !== "string") {
    throw new Error("url is required: the address of the MCP server");
  }
  let url: URL;
  try {
    url = new URL(body["url"].trim());
  } catch {
    throw new Error("url is no address");
  }
  if (url.protocol !== "https:" || url.username !== "" || url.password !== "") {
    throw new Error("url must begin with https:// and hold no sign-in");
  }
  const auth = AUTHS.find((one) => one === (body["auth"] ?? "oauth"));
  const access = ACCESSES.find((one) => one === (body["access"] ?? ADDED_ACCESS));
  if (auth === undefined || access === undefined) {
    throw new Error("auth is oauth or bearer, and access is read, write or open");
  }
  const said = typeof body["description"] === "string" ? body["description"].trim() : "";
  url.hash = "";
  return {
    id,
    url: url.href,
    description: (said === "" ? `MCP server at ${url.host}` : said).slice(0, MOST_DESCRIPTION),
    auth,
    access,
  };
}

const AGENT_MAY: Readonly<Record<Connector["access"], string>> = {
  read: "You can only read there.",
  write: "You can read freely; a change waits for your owner's approval.",
  open: "You can read and make changes without asking.",
};

/** What an agent is told of the servers its owner added; undefined for none. */
export function addedConnectorsText(connectors: ReadonlyArray<Connector>): string | undefined {
  const added = connectors.filter(({ id }) => connectorById(id) === undefined);
  return added.length === 0
    ? undefined
    : [
        "Your owner also added these connectors. tool_search loads their tools like the others':",
        ...added.map(
          ({ id, description, access }) => `- ${id}: ${description}. ${AGENT_MAY[access]}`,
        ),
      ].join("\n");
}

/** What agents may do with a connector, as a person is told. */
export function describeAccess(access: Connector["access"]): string {
  switch (access) {
    case "read":
      return "read only";
    case "write":
      return "reads freely, and asks you before it changes anything";
    case "open":
      return "reads and changes without asking";
  }
}

const READ_VERB =
  "(get|list|search|find|fetch|read|query|view|describe|lookup|retrieve|show|count)";

export type McpTool = {
  name: string;
  description?: string;
  inputSchema: JsonObject;
  annotations?: { readOnlyHint?: boolean; destructiveHint?: boolean };
  serverId: string;
};

export type Gate = "run" | "approve";

export function isRead(connector: Connector, tool: Pick<McpTool, "name" | "annotations">): boolean {
  if (tool.annotations?.readOnlyHint === true) {
    return true;
  }
  if (tool.annotations?.readOnlyHint === false || tool.annotations?.destructiveHint === true) {
    return false;
  }
  // Remote MCP servers prefix tool names (`slack_read_channel`, `notion-search`).
  return new RegExp(`^(${connector.id}[_-]|notion-)?${READ_VERB}([_-]|$)`, "i").test(tool.name);
}

export function gate(
  connector: Connector,
  tool: Pick<McpTool, "name" | "annotations">,
): Gate | undefined {
  if (isRead(connector, tool)) {
    return "run";
  }
  if (connector.access === "read" || connector.blocked?.includes(tool.name)) {
    return undefined;
  }
  return connector.access === "open" || connector.free?.includes(tool.name) ? "run" : "approve";
}

export type CatalogTool = {
  connector: string;
  name: string;
  description: string;
  /** JSON-encoded schema string so Cloudflare DO RPC `Serializable` avoids recursive JSON types. */
  inputSchemaJson: string;
  gate: Gate;
  /** Only reads replay after a restart so writes cannot execute twice. */
  read: boolean;
};

export type CallResult = {
  isError: boolean;
  content: Array<
    { type: "text"; text: string } | { type: "image"; data: string; mimeType: string }
  >;
};

export function toolName(tool: Pick<CatalogTool, "connector" | "name">): string {
  return `${tool.connector}__${tool.name}`;
}

export function normalizeCallResult(raw: unknown): CallResult {
  if (!isJsonObject(raw)) {
    return { isError: false, content: [{ type: "text", text: String(raw) }] };
  }
  const content: CallResult["content"] = [];
  const rawContent = raw["content"];
  if (Array.isArray(rawContent)) {
    for (const item of rawContent) {
      if (isJsonObject(item)) {
        if (item["type"] === "text" && typeof item["text"] === "string") {
          content.push({ type: "text", text: item["text"] });
          continue;
        }
        if (
          item["type"] === "image" &&
          typeof item["data"] === "string" &&
          typeof item["mimeType"] === "string"
        ) {
          content.push({ type: "image", data: item["data"], mimeType: item["mimeType"] });
          continue;
        }
      }
      content.push({ type: "text", text: JSON.stringify(item) });
    }
  }
  if (content.length === 0 && raw["structuredContent"] !== undefined) {
    content.push({ type: "text", text: JSON.stringify(raw["structuredContent"]) });
  }
  return { isError: raw["isError"] === true, content };
}
