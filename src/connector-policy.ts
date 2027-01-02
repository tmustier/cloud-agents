import type { JsonObject } from "@earendil-works/pi-durable";
import { ownsReason } from "./call-reason.ts";
import { SERVICES } from "./connector-directory";
import type { APPS } from "./connector-directory";
import { problemText } from "./connection-problems.ts";
import type { ConnectionProblem } from "./connection-problems.ts";
import { SAVE_ATTACHMENTS } from "./gmail-attachments.ts";
import { isJsonObject, parseJsonObject } from "./parse";

export type Connector = {
  readonly id: string;
  readonly url: string;
  readonly description: string;
  readonly auth: "oauth" | "bearer" | "client";
  readonly access: "read" | "write" | "open";
  readonly free?: ReadonlyArray<string>;
  readonly blocked?: ReadonlyArray<string>;
  readonly client?: { readonly app: keyof typeof APPS; readonly scope: string };
  readonly accountTools?: { readonly list: string; readonly add: string };
  readonly service?: string;
  readonly account?: string;
};

export type OwnApp = { id: string; secret: string };

export function readOwnApp(value: unknown): OwnApp | undefined {
  if (
    !isJsonObject(value) ||
    typeof value["id"] !== "string" ||
    typeof value["secret"] !== "string"
  ) {
    return undefined;
  }
  const [id, secret] = [value["id"].trim(), value["secret"].trim()];
  return id === "" || secret === "" ? undefined : { id, secret };
}

export type NeededApp = {
  name: string;
  setup: string;
  guide: string;
  redirectUri: string;
  hasOther: boolean;
};

export type ConnectResult = {
  state: string;
  authUrl?: string;
  needsApp?: NeededApp;
  error?: string;
};

type ConnectionFailure = { error: string; recovery?: "retry" | "sign-in" };

export function connectionFailure(
  error: string | null | undefined,
  auth: Connector["auth"],
): ConnectionFailure {
  const reason = error ?? "";
  if (/invalid_client|unauthorized_client|redirect_uri_mismatch/i.test(reason)) {
    return { error: "The service rejected the app. Check its client ID, secret and redirect URI." };
  }
  if (/\b429\b|rate limit|too many requests/i.test(reason)) {
    return { error: "The service received too many requests. Try again later.", recovery: "retry" };
  }
  if (/\b(408|504)\b|timed? ?out|etimedout/i.test(reason)) {
    return { error: "The connection timed out. Try again later.", recovery: "retry" };
  }
  if (
    /\b(401|403)\b|unauthori[sz]ed|forbidden|access.denied|invalid_(grant|token)|invalid api key/i.test(
      reason,
    )
  ) {
    return auth === "bearer"
      ? { error: "The service refused access. Check the API key and its permissions." }
      : {
          error: "The service refused access. Sign in again with an account that has access.",
          recovery: "sign-in",
        };
  }
  if (/\b(404|405|410)\b|not found|invalid url/i.test(reason)) {
    return { error: "No MCP server answered there. Check the server address." };
  }
  if (/\b5\d\d\b|unavailable/i.test(reason)) {
    return { error: "The service is unavailable. Try again later.", recovery: "retry" };
  }
  if (/fetch failed|failed to fetch|network|econn|enotfound|dns/i.test(reason)) {
    return {
      error: "Couldn’t reach the service. Check the address or try again later.",
      recovery: "retry",
    };
  }
  return { error: "Couldn’t connect" };
}

export type ConnectorAccount = { email: string; isDefault: boolean };

export type ConnectorStatusRow = {
  id: string;
  description: string;
  auth: Connector["auth"];
  access: Connector["access"];
  added?: string;
  service?: string;
  account?: string;
  state: string;
  error?: string;
  recovery?: ConnectionFailure["recovery"];
  tools: number;
  offered: number;
  approval: number;
  takesAccounts?: boolean;
  sender?: string | null;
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
      "Superhuman email and calendar as the owner, for each of their accounts: read and draft; sending needs their approval",
    auth: "oauth",
    access: "write",
    accountTools: { list: "list_accounts", add: "add_account" },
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
const API_WORDS: ReadonlySet<string> = new Set(["tools", "callback", "directory"]);
const AUTHS: ReadonlyArray<Connector["auth"]> = ["oauth", "bearer"];
const ACCESSES: ReadonlyArray<Connector["access"]> = ["read", "write", "open"];
// agent-default (not a user rule): 2026-12-26 — a server its owner added asks before it changes anything, unless they say otherwise.
const ADDED_ACCESS: Connector["access"] = "write";
// agent-default (not a user rule): 2026-12-26 — agents read a connector's description when they look for tools.
const MOST_DESCRIPTION = 200;
// agent-default (not a user rule): 2026-12-27
const ACCOUNT = /^[\p{L}\p{N}][\p{L}\p{N} @._-]{0,39}$/u;

function ofService(id: string, service: string, body: JsonObject): Connector {
  const builtIn = connectorById(service);
  const found = SERVICES.find((one) => one.id === service);
  const account = typeof body["account"] === "string" ? body["account"].trim() : "";
  const access = ACCESSES.find(
    (one) => one === (body["access"] ?? builtIn?.access ?? ADDED_ACCESS),
  );
  if (account !== "" && !ACCOUNT.test(account)) {
    throw new Error("name the account with up to 40 letters, digits, spaces and @ . _ -");
  }
  if (access === undefined) {
    throw new Error("access is read, write or open");
  }
  const which = { id, access, service, ...(account !== "" && { account }) };
  const describe = (text: string) =>
    account === "" ? text : `${text}. Their account “${account}”`;
  if (builtIn !== undefined) {
    return { ...builtIn, ...which, description: describe(builtIn.description) };
  }
  if (found === undefined) {
    throw new Error(`no service ${service} in the directory`);
  }
  return {
    ...which,
    url: found.url,
    description: describe(`${found.name}: ${found.about}`),
    auth: found.client === undefined ? "oauth" : "client",
    ...(found.client !== undefined && { client: found.client }),
    ...(found.free !== undefined && { free: found.free }),
  };
}

export function parseAddedConnector(id: string, body: unknown): Connector {
  if (!ADDED_ID.test(id)) {
    throw new Error("name it with 2 to 31 lower-case letters, digits and hyphens, a letter first");
  }
  if (connectorById(id) !== undefined || API_WORDS.has(id)) {
    throw new Error(`${id} is built in; pick another name`);
  }
  if (isJsonObject(body) && typeof body["service"] === "string") {
    return ofService(id, body["service"], body);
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

export function withAccess(connector: Connector, access: unknown): Connector {
  const found = ACCESSES.find((one) => one === access);
  if (found === undefined) {
    throw new Error("access is read, write or open");
  }
  return { ...connector, access: found };
}

const AGENT_MAY: Readonly<Record<Connector["access"], string>> = {
  read: "You can only read there.",
  write: "You can read freely; a change waits for your owner's approval.",
  open: "You can read and make changes without asking. When its server wants your owner to confirm a call, as Gmail has so far for every email to somebody else but not for one only to the connected address, they are shown it as an approval card and the call pauses until they answer.",
};

export function addedConnectorsText(
  connectors: ReadonlyArray<Connector>,
  problems: ReadonlyArray<ConnectionProblem> = [],
): string | undefined {
  const added = connectors.filter(({ id }) => connectorById(id) === undefined);
  return added.length === 0
    ? undefined
    : [
        "Your owner also added these connectors. tool_search loads their tools like the others':",
        ...added.map(({ id, description, access }) => {
          const problem = problems.find((one) => one.id === id);
          return `- ${id}: ${description}. ${problem === undefined ? AGENT_MAY[access] : problemText(problem)}`;
        }),
      ].join("\n");
}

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

export type KeptTools = { url: string; tools: Array<McpTool> };

export function offeredTools(
  { id, url }: Pick<Connector, "id" | "url">,
  state: string | undefined,
  listed: ReadonlyArray<McpTool>,
  kept: KeptTools | undefined,
): Array<McpTool> {
  const now = listed.filter((tool) => tool.serverId === id);
  if (state === "ready" || now.length > 0 || kept?.url !== url) {
    return now;
  }
  return kept.tools;
}

export type Gate = "run" | "approve";

type MailService = "gmail" | "superhuman";

export const isGmail = ({ service, url }: Pick<Connector, "service" | "url">): boolean =>
  service === "gmail" || new URL(url).hostname === "gmailmcp.googleapis.com";

export function mailSend(connector: Connector, name: string): MailService | undefined {
  if (!/^(?:send_(?:draft|e?mail|message)|reply|forward)$/.test(name)) {
    return undefined;
  }
  if (isGmail(connector)) {
    return "gmail";
  }
  const host = new URL(connector.url).hostname;
  return connector.service === "superhuman" || host === "mcp.mail.superhuman.com"
    ? "superhuman"
    : undefined;
}

export function isRead(connector: Connector, tool: Pick<McpTool, "name" | "annotations">): boolean {
  if (mailSend(connector, tool.name) !== undefined) {
    return false;
  }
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
  if (connector.blocked?.includes(tool.name)) {
    return undefined;
  }
  if (isRead(connector, tool)) {
    return "run";
  }
  if (connector.access === "read") {
    return undefined;
  }
  return connector.access === "open" || connector.free?.includes(tool.name) ? "run" : "approve";
}

export type CatalogTool = {
  connector: string;
  name: string;
  description: string;
  // JSON-encoded, as Durable Object RPC's `Serializable` doesn't allow recursive JSON types.
  inputSchemaJson: string;
  gate: Gate;
  mail?: MailService;
  isOwn?: true;
  read: boolean;
};

export const takesReason = (
  tool: Pick<CatalogTool, "gate" | "mail" | "isOwn" | "inputSchemaJson">,
): boolean =>
  (tool.gate === "approve" || tool.mail !== undefined) &&
  tool.isOwn !== true &&
  !ownsReason(parseJsonObject(tool.inputSchemaJson));

function besideGmail(tool: CatalogTool): Array<CatalogTool> {
  if (tool.name !== "get_message" && tool.name !== "get_thread") {
    return [tool];
  }
  const [first = "", ...rest] = tool.description.split("\n");
  const hint = `${tool.connector}__${SAVE_ATTACHMENTS.name} saves the attached files, which this only lists.`;
  const told = { ...tool, description: [`${first} ${hint}`.trim(), ...rest].join("\n") };
  return tool.name === "get_thread"
    ? [told]
    : [
        told,
        { connector: tool.connector, ...SAVE_ATTACHMENTS, gate: "run", read: true, isOwn: true },
      ];
}

export function agentCatalog(
  tools: Array<CatalogTool>,
  connectors: Array<Connector>,
): Array<CatalogTool> {
  return tools.flatMap((tool): Array<CatalogTool> => {
    const connector = connectors.find(({ id }) => id === tool.connector);
    if (connector === undefined || connector.blocked?.includes(tool.name)) {
      return [];
    }
    const mail = mailSend(connector, tool.name);
    if (mail === undefined) {
      return isGmail(connector) ? besideGmail(tool) : [tool];
    }
    const present = gate(connector, tool);
    if (present === undefined) {
      return [];
    }
    return [{ ...tool, gate: present, read: false, mail }];
  });
}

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

const textOf = ({ content }: CallResult): string =>
  content.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("\n");

export function accountsIn(result: CallResult): Array<ConnectorAccount> {
  const text = textOf(result);
  if (result.isError) {
    throw new Error(text);
  }
  const { accounts } = parseJsonObject(text);
  if (!Array.isArray(accounts)) {
    throw new Error(`No accounts in: ${text}`);
  }
  return accounts.flatMap((account) =>
    isJsonObject(account) && typeof account["accountEmail"] === "string"
      ? [{ email: account["accountEmail"], isDefault: account["isPrimary"] === true }]
      : [],
  );
}

export function accountLinkIn(result: CallResult): string {
  const text = textOf(result).replaceAll(String.raw`\u0026`, "&");
  const links = [...text.matchAll(/https:\/\/[^\s"'<>\\)\]]+/g)].map(([link]) => link);
  const link = links.find((one) => new URL(one).pathname.includes("/link")) ?? links[0];
  if (result.isError || link === undefined) {
    throw new Error(text === "" ? "The server gave no link" : text);
  }
  return link;
}
