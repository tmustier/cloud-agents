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
