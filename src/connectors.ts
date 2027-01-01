import type {
  Extension,
  JsonObject,
  ToolExecutionApi,
  ToolExecutionResult,
  ToolPark,
  ToolRegistration,
} from "@earendil-works/pi-durable";
import {
  Client,
  StreamableHTTPClientTransport,
  discoverOAuthServerInfo,
  refreshAuthorization,
} from "@modelcontextprotocol/client";
import { CfWorkerJsonSchemaValidator } from "@modelcontextprotocol/client/validators/cf-worker";
import { DurableObjectOAuthClientProvider } from "agents";
import { MCPClientManager } from "agents/mcp/client";
import { reasonIn, withReason } from "./call-reason";
import {
  connectionFailure,
  connectorById,
  gate,
  isGmail,
  isRead,
  normalizeCallResult,
  offeredTools,
  takesReason,
  toolName,
} from "./connector-policy";
import type { KeptTools } from "./connector-policy";
import { problemOf } from "./connection-problems";
import type { ConnectionProblem } from "./connection-problems";
import type { DraftFiles } from "./draft-files";
import type {
  CallResult,
  CatalogTool,
  ConnectResult,
  Connector,
  ConnectorStatusRow,
  McpTool,
  OwnApp,
} from "./connector-policy";
import { questionIn, wantsToAsk } from "./connector-question";
import type { ConnectorAnswer, ConnectorQuestion } from "./connector-question";
import { formatError, isJsonObject, parseJsonObject } from "./parse";

export {
  CONNECTORS,
  connectorById,
  gate,
  isRead,
  normalizeCallResult,
  toolName,
} from "./connector-policy";
export type {
  CallResult,
  CatalogTool,
  ConnectResult,
  Connector,
  ConnectorStatusRow,
  Gate,
  McpTool,
} from "./connector-policy";

type StaticClient = { client_id: string; client_secret: string; scope: string };

/** Makes Google give a token that can be renewed, and ask which account, instead of taking the one signed in. */
const GOOGLE_ASKS = { access_type: "offline", prompt: "consent select_account" };

class ConnectorAuthProvider extends DurableObjectOAuthClientProvider {
  readonly #lookup: (serverId: string) => StaticClient | undefined;

  constructor(
    storage: DurableObjectStorage,
    callbackUrl: string,
    lookup: (serverId: string) => StaticClient | undefined,
  ) {
    super(storage, "cloud-agents", callbackUrl);
    this.#lookup = lookup;
  }

  override get serverId(): string {
    return super.serverId;
  }

  override set serverId(serverId: string) {
    super.serverId = serverId;
    const client = this.#lookup(serverId);
    if (client !== undefined) {
      this.clientId = client.client_id;
    }
  }

  override async clientInformation(
    context?: Parameters<DurableObjectOAuthClientProvider["clientInformation"]>[0],
  ) {
    const client = this.#lookup(this.serverId);
    if (client === undefined) {
      return super.clientInformation(context);
    }
    const stored = await super.clientInformation(context);
    return {
      ...stored,
      client_id: client.client_id,
      client_secret: client.client_secret,
      token_endpoint_auth_method: "client_secret_post",
    };
  }

  override async redirectToAuthorization(url: URL): Promise<void> {
    const client = this.#lookup(this.serverId);
    if (client !== undefined) {
      // Without it, the sign-in asks for every scope the server knows.
      url.searchParams.set("scope", client.scope);
      if (url.hostname === "accounts.google.com") {
        for (const [name, value] of Object.entries(GOOGLE_ASKS)) {
          url.searchParams.set(name, value);
        }
      }
    }
    return super.redirectToAuthorization(url);
  }
}

function toMcpTools(rawTools: ReadonlyArray<unknown>): Array<McpTool> {
  const tools: Array<McpTool> = [];
  for (const item of rawTools) {
    if (!isJsonObject(item)) {
      continue;
    }
    const name = item["name"];
    const serverId = item["serverId"];
    const inputSchema = item["inputSchema"];
    if (typeof name !== "string" || typeof serverId !== "string" || !isJsonObject(inputSchema)) {
      continue;
    }
    const tool: McpTool = { name, serverId, inputSchema };
    if (typeof item["description"] === "string") {
      tool.description = item["description"];
    }
    const rawAnnotations = item["annotations"];
    if (isJsonObject(rawAnnotations)) {
      const annotations: NonNullable<McpTool["annotations"]> = {};
      if (typeof rawAnnotations["readOnlyHint"] === "boolean") {
        annotations.readOnlyHint = rawAnnotations["readOnlyHint"];
      }
      if (typeof rawAnnotations["destructiveHint"] === "boolean") {
        annotations.destructiveHint = rawAnnotations["destructiveHint"];
      }
      tool.annotations = annotations;
    }
    tools.push(tool);
  }
  return tools;
}

const toolsKey = (id: string) => `connectorTools:${id}`;
/** There while a service refuses to renew a sign-in, which the connection itself doesn't show. */
const endedKey = (id: string) => `connectorEnded:${id}`;
const triedKey = (id: string) => `connectorTried:${id}`;

const isGrantRefused = (error: unknown): boolean =>
  typeof error === "object" && error !== null && "code" in error && error.code === "invalid_grant";

const SIGN_IN_ENDED = "The service ended the sign-in. Sign in again.";

// agent-default (not a user rule): 2026-12-30 — how soon a connection that failed for want of an answer is tried again,
// once somebody looks at it.
const TRY_AGAIN_MS = 5 * 60_000;

/**
 * Control-side connector registry: owns OAuth sign-in callbacks, token storage, refresh, and tool catalog discovery.
 */
export class Connectors {
  readonly mcp: MCPClientManager;
  readonly #storage: DurableObjectStorage;
  readonly #origin: () => string;
  /** The built-in connectors and those the owner added. */
  readonly #all: () => ReadonlyArray<Connector>;

  constructor(
    storage: DurableObjectStorage,
    origin: () => string,
    appOf: (connector: Connector) => OwnApp | undefined,
    all: () => ReadonlyArray<Connector>,
  ) {
    this.#storage = storage;
    this.#origin = origin;
    this.#all = all;
    const lookup = (serverId: string): StaticClient | undefined => {
      const connector = all().find(({ id }) => id === serverId);
      const app = connector?.client === undefined ? undefined : appOf(connector);
      return connector?.client === undefined || app === undefined
        ? undefined
        : { client_id: app.id, client_secret: app.secret, scope: connector.client.scope };
    };
    this.mcp = new MCPClientManager("cloud-agents", "0.1.0", {
      createAuthProvider: (callbackUrl) => new ConnectorAuthProvider(storage, callbackUrl, lookup),
    });
  }

  callbackUrl(): string {
    return `${this.#origin()}/connectors/callback`;
  }

  /** Register and connect one connector. Returns a sign-in link when the server requires OAuth. */
  async connect(connector: Connector, bearer?: string): Promise<ConnectResult> {
    try {
      return await this.#connect(connector, bearer);
    } catch (error) {
      return {
        state: "failed",
        error: connectionFailure(formatError(error), connector.auth).error,
      };
    }
  }

  async #connect(connector: Connector, bearer?: string): Promise<ConnectResult> {
    this.#storage.kv.delete(endedKey(connector.id));
    if (this.mcp.listServers().some((row) => row.id === connector.id)) {
      await this.mcp.removeServer(connector.id);
    }
    const transport =
      connector.auth === "bearer" && bearer
        ? { type: "auto" as const, headers: { Authorization: `Bearer ${bearer}` } }
        : { type: "auto" as const };
    await this.mcp.registerServer(connector.id, {
      url: connector.url,
      name: connector.id,
      callbackUrl: this.callbackUrl(),
      transport,
    });
    let settled = await this.mcp.connectAndDiscover(connector.id);
    if (settled.state === "ready" && connector.client !== undefined) {
      const authUrl = await this.#askToSignIn(connector);
      settled = { state: "authenticating", authUrl };
    }
    const result: ConnectResult = { state: settled.state };
    if (settled.state === "authenticating" && settled.authUrl) {
      result.authUrl = settled.authUrl;
    }
    if (settled.state === "failed") {
      result.error = connectionFailure(settled.error, connector.auth).error;
    }
    return result;
  }

  /** Google's servers list their tools to anyone and ask for a sign-in at the first call, so this makes one. */
  async #askToSignIn(connector: Connector): Promise<string> {
    const tool = toMcpTools(this.mcp.listTools()).find(
      (one) => one.serverId === connector.id && isRead(connector, one),
    );
    let problem = "it has no tool that reads";
    if (tool !== undefined) {
      try {
        await this.mcp.callTool({ serverId: connector.id, name: tool.name, arguments: {} });
        problem = "it answered without a sign-in";
      } catch (error) {
        problem = formatError(error);
      }
    }
    const authUrl = this.mcp.listServers().find(({ id }) => id === connector.id)?.auth_url;
    if (!authUrl) {
      throw new Error(problem);
    }
    return authUrl;
  }

  async status(): Promise<Array<ConnectorStatusRow>> {
    await this.mcp.waitForConnections({ timeout: 10_000 });
    return this.#statusFrom(toMcpTools(this.mcp.listTools()));
  }

  async #statusFrom(tools: ReadonlyArray<McpTool>): Promise<Array<ConnectorStatusRow>> {
    const rows = new Map(this.mcp.listServers().map((row) => [row.id, row]));
    const all = this.#all();
    const unsignedChecks = await Promise.all(
      all.map(async ({ id, client }) =>
        // Google's servers list their tools to anyone, so one of them is ready without a sign-in too.
        client !== undefined && rows.has(id) && (await this.oauthAccessToken(id)) === undefined
          ? id
          : undefined,
      ),
    );
    const unsigned = new Set(unsignedChecks.filter((id): id is string => id !== undefined));
    const status = all.map((connector) => {
      const row = rows.get(connector.id);
      const own = tools.filter((tool) => tool.serverId === connector.id);
      const gates = own.map((tool) => gate(connector, tool));
      const statusRow: ConnectorStatusRow = {
        id: connector.id,
        description: connector.description,
        auth: connector.auth,
        access: connector.access,
        ...(connectorById(connector.id) === undefined && { added: connector.url }),
        ...(connector.service !== undefined && { service: connector.service }),
        ...(connector.account !== undefined && { account: connector.account }),
        ...(connector.accountTools !== undefined && { takesAccounts: true }),
        state: this.#stateOf(connector.id, row !== undefined, unsigned.has(connector.id)),
        tools: own.length,
        offered: gates.filter((g) => g !== undefined).length,
        approval: gates.filter((g) => g === "approve").length,
      };
      if (this.#hasEnded(connector.id)) {
        Object.assign(statusRow, { state: "failed", error: SIGN_IN_ENDED, recovery: "sign-in" });
      } else if (statusRow.state === "failed") {
        Object.assign(
          statusRow,
          connectionFailure(this.mcp.mcpConnections[connector.id]?.connectionError, connector.auth),
        );
      } else if (row?.auth_url) {
        statusRow.authUrl = row.auth_url;
      }
      return statusRow;
    });
    this.#tryAgain(status);
    return status;
  }

  #hasEnded = (id: string): boolean => this.#storage.kv.get<boolean>(endedKey(id)) === true;

  #stateOf(id: string, isRegistered: boolean, isUnsigned: boolean): string {
    const state = this.mcp.mcpConnections[id]?.connectionState;
    if (state === undefined) {
      return isRegistered ? "registered" : "not connected";
    }
    return state === "ready" && isUnsigned ? "authenticating" : state;
  }

  /** The MCP client keeps a failure for good, also one that would be over by now. */
  #tryAgain(status: ReadonlyArray<ConnectorStatusRow>): void {
    const { kv } = this.#storage;
    const now = Date.now();
    for (const { id, state, recovery } of status) {
      if (
        state === "failed" &&
        recovery === "retry" &&
        now - (kv.get<number>(triedKey(id)) ?? 0) >= TRY_AGAIN_MS
      ) {
        kv.put(triedKey(id), now);
        this.mcp.connectAndDiscover(id).catch(() => {});
      }
    }
  }

  /** The connections whose tools agents can't call, and why. */
  async problems(): Promise<Array<ConnectionProblem>> {
    return (await this.agentInfo()).problems;
  }

  /** Catalog and connection problems together in one discovery pass for an agent cold start. */
  async agentInfo(): Promise<{
    catalog: Array<CatalogTool>;
    problems: Array<ConnectionProblem>;
  }> {
    await this.mcp.waitForConnections({ timeout: 10_000 });
    const listed = toMcpTools(this.mcp.listTools());
    const status = await this.#statusFrom(listed);
    const catalog = this.#catalogFrom(listed);
    const problems = status.flatMap(
      (row) =>
        problemOf({
          ...row,
          offered: catalog.filter(({ connector }) => connector === row.id).length,
        }) ?? [],
    );
    return { catalog, problems };
  }

  async catalog(): Promise<Array<CatalogTool>> {
    await this.mcp.waitForConnections({ timeout: 10_000 });
    return this.#catalogFrom(toMcpTools(this.mcp.listTools()));
  }

  #catalogFrom(listed: ReadonlyArray<McpTool>): Array<CatalogTool> {
    return this.#all().flatMap((connector) =>
      this.#offered(connector, listed).flatMap((tool) => {
        const g = gate(connector, tool);
        if (g === undefined) {
          return [];
        }
        return [
          {
            connector: connector.id,
            name: tool.name,
            description: tool.description ?? "",
            inputSchemaJson: JSON.stringify(tool.inputSchema),
            gate: g,
            read: isRead(connector, tool),
          },
        ];
      }),
    );
  }

  #offered({ id, url }: Connector, listed: ReadonlyArray<McpTool>): Array<McpTool> {
    const { kv } = this.#storage;
    const kept = kv.get<KeptTools>(toolsKey(id));
    const state = this.mcp.mcpConnections[id]?.connectionState;
    const tools = offeredTools({ id, url }, state, listed, kept);
    if (state === "ready") {
      const now: KeptTools = { url, tools };
      if (JSON.stringify(now) !== JSON.stringify(kept)) {
        kv.put(toolsKey(id), now);
      }
    }
    return tools;
  }

  /** Ends a connector's sign-in, and what it offered with it. */
  async disconnect(id: string): Promise<boolean> {
    for (const key of [toolsKey(id), endedKey(id), triedKey(id)]) {
      this.#storage.kv.delete(key);
    }
    const isRegistered = this.mcp.listServers().some((row) => row.id === id);
    if (isRegistered) {
      await this.mcp.removeServer(id);
    }
    return isRegistered;
  }

  /** Read a bearer token stored in MCPClientManager transport headers (for servers connected before Vault storage). */
  storedBearer(id: string): string | undefined {
    const headers: unknown = this.mcp.mcpConnections[id]?.options.transport.headers;
    if (!isJsonObject(headers)) {
      return undefined;
    }
    const auth = Object.entries(headers).find(
      ([key]) => key.toLowerCase() === "authorization",
    )?.[1];
    if (typeof auth !== "string") {
      return undefined;
    }
    const match = /^Bearer\s+(.+)$/i.exec(auth);
    return match?.[1];
  }

  async oauthAccessToken(id: string): Promise<string | undefined> {
    const authProvider = this.mcp.mcpConnections[id]?.options.transport.authProvider;
    if (authProvider === undefined) {
      return undefined;
    }
    const tokens = await authProvider.tokens();
    return tokens?.access_token;
  }

  /** Another token than the `refused` one; undefined when the service gives none, as the sign-in has ended. */
  async renew(connector: Connector, refused: string | undefined): Promise<string | undefined> {
    const { kv } = this.#storage;
    let token: string | undefined;
    try {
      token = await this.refreshOAuth(connector);
    } catch (error) {
      if (!isGrantRefused(error)) {
        throw error;
      }
    }
    if (token === undefined || token === refused) {
      kv.put(endedKey(connector.id), true);
      return undefined;
    }
    kv.delete(endedKey(connector.id));
    return token;
  }

  /**
   * Explicitly refreshes an OAuth connector's access token using `@modelcontextprotocol/client`.
   * Rediscovers AS metadata because `DurableObjectOAuthClientProvider.saveTokens` deletes cached discovery after sign-in.
   */
  async refreshOAuth(connector: Connector): Promise<string | undefined> {
    const authProvider = this.mcp.mcpConnections[connector.id]?.options.transport.authProvider;
    if (authProvider === undefined) {
      return undefined;
    }
    const tokens = await authProvider.tokens();
    if (tokens === undefined) {
      return undefined;
    }
    if (!tokens.refresh_token) {
      return tokens.access_token;
    }
    const clientInformation = await authProvider.clientInformation();
    if (clientInformation === undefined) {
      throw new Error(`Connector ${connector.id} has no stored OAuth client information`);
    }
    const serverInfo = await discoverOAuthServerInfo(connector.url);
    const refreshOptions: Parameters<typeof refreshAuthorization>[1] = {
      clientInformation,
      refreshToken: tokens.refresh_token,
    };
    if (serverInfo.authorizationServerMetadata !== undefined) {
      refreshOptions.metadata = serverInfo.authorizationServerMetadata;
    }
    if (serverInfo.resourceMetadata?.resource) {
      refreshOptions.resource = new URL(serverInfo.resourceMetadata.resource);
    }
    if (authProvider.addClientAuthentication !== undefined) {
      refreshOptions.addClientAuthentication = authProvider.addClientAuthentication;
    }
    const newTokens = await refreshAuthorization(serverInfo.authorizationServerUrl, refreshOptions);
    await authProvider.saveTokens(newTokens);
    return newTokens.access_token;
  }
}

/** The first MCP version in which a call can stop at a question and be made again, hours later, with the answer. */
const ASKS_SINCE = "2026-07-28";

const failed = (text: string): CallResult => ({ isError: true, content: [{ type: "text", text }] });

/**
 * Per-agent MCP client pool that routes every HTTP request through the stateless Egress entrypoint so credentials never
 * enter the Agent Durable Object and tool calls do not bottleneck on Control.
 */
export class ConnectorProxyPool {
  readonly #clients = new Map<string, Promise<Client>>();
  readonly #proxyFor: (connectorId: string) => Fetcher | Promise<Fetcher>;
  readonly #added: (connectorId: string) => Promise<Connector | undefined>;
  /** Connectors whose server asks the owner things. Only they are told that this client can ask. */
  readonly #asking = new Set<string>();

  readonly drafts: DraftFiles | undefined;
  /** The address that what the owner approves goes out from, when it does through their own sign-in to Gmail; empty when unknown. */
  readonly sendsAsOwner: ((connectorId: string) => Promise<string | undefined>) | undefined;

  /** `added` finds a connector that is not built in; `drafts` keeps the files that go into Gmail drafts. */
  constructor(
    proxyFor: (connectorId: string) => Fetcher | Promise<Fetcher>,
    added: (connectorId: string) => Promise<Connector | undefined>,
    drafts?: DraftFiles,
    sendsAsOwner?: (connectorId: string) => Promise<string | undefined>,
  ) {
    this.#proxyFor = proxyFor;
    this.#added = added;
    this.drafts = drafts;
    this.sendsAsOwner = sendsAsOwner;
  }

  async call(
    connectorId: string,
    name: string,
    args: JsonObject,
    options?: { retryable?: boolean },
  ): Promise<CallResult> {
    const outcome = await this.ask(connectorId, name, args, options);
    return "question" in outcome
      ? failed(`${connectorId} wants its owner to confirm this, which can't be done from here`)
      : outcome;
  }

  /** Like `call`, but hands back what the server wants to ask the owner first. `answer` is what they said to that. */
  async ask(
    connectorId: string,
    name: string,
    args: JsonObject,
    options?: { retryable?: boolean; answer?: ConnectorAnswer },
  ): Promise<CallResult | { question: ConnectorQuestion }> {
    const connector = connectorById(connectorId) ?? (await this.#added(connectorId));
    if (connector === undefined) {
      return failed(`Unknown connector ${connectorId}`);
    }
    if (options?.answer !== undefined) {
      this.#expectQuestions(connector.id);
    }
    const params = { name, arguments: args, ...options?.answer };
    const invoke = async (client: Client) => {
      const result: unknown = await client.callTool(params, { allowInputRequired: true });
      const question = questionIn(result);
      if (question !== undefined) {
        return { question };
      }
      const done = normalizeCallResult(result);
      if (isGmail(connector)) {
        await this.drafts?.note(connector.id, name, args, done);
      }
      return done;
    };
    const firstClient = this.#clientFor(connector);
    try {
      return await invoke(await firstClient);
    } catch (error) {
      this.#evict(connector.id, firstClient);
      const isRefusedUnasked = wantsToAsk(error) && !this.#asking.has(connector.id);
      if (isRefusedUnasked) {
        this.#asking.add(connector.id);
      } else if (options?.retryable !== true) {
        throw error;
      }
      return invoke(await this.#clientFor(connector));
    }
  }

  #expectQuestions(id: string): void {
    if (this.#asking.has(id)) {
      return;
    }
    this.#asking.add(id);
    const client = this.#clients.get(id);
    if (client !== undefined) {
      this.#evict(id, client);
    }
  }

  #evict(id: string, expected: Promise<Client>): void {
    if (this.#clients.get(id) !== expected) {
      return;
    }
    this.#clients.delete(id);
    void expected.then(
      (client) => client.close().catch(() => {}),
      () => {},
    );
  }

  #clientFor(connector: Connector): Promise<Client> {
    const existing = this.#clients.get(connector.id);
    if (existing !== undefined) {
      return existing;
    }
    const connecting = this.#connect(connector).catch((error: unknown) => {
      if (this.#clients.get(connector.id) === connecting) {
        this.#clients.delete(connector.id);
      }
      throw error;
    });
    this.#clients.set(connector.id, connecting);
    return connecting;
  }

  async #connect(connector: Connector): Promise<Client> {
    const proxy = await this.#proxyFor(connector.id);
    // Standard AJV fails under Workers' CSP (no runtime code generation); CfWorkerJsonSchemaValidator avoids eval.
    const client = new Client(
      { name: "cloud-agents", version: "0.2.0" },
      {
        jsonSchemaValidator: new CfWorkerJsonSchemaValidator(),
        ...(this.#asking.has(connector.id) && {
          capabilities: { elicitation: { form: {} } },
          versionNegotiation: { mode: { pin: ASKS_SINCE } },
          inputRequired: { autoFulfill: false },
        }),
      },
    );
    const transport = new StreamableHTTPClientTransport(new URL(connector.url), {
      fetch: (input, init) => {
        const request = new Request(input, init);
        return proxy.fetch(request);
      },
    });
    await client.connect(transport);
    return client;
  }
}

/**
 * Builds one deferred pi-durable extension per connector so `tool_search` loads tools on demand.
 */
export function connectorExtensions(
  connectors: ReadonlyArray<Pick<Connector, "id" | "description">>,
  catalog: ReadonlyArray<CatalogTool>,
  call: (
    tool: CatalogTool,
    args: JsonObject,
    api: ToolExecutionApi,
    context: Parameters<ToolRegistration["execute"]>[2],
    reason: string | undefined,
  ) => Promise<ToolExecutionResult | ToolPark>,
): Array<Extension> {
  return connectors.map((connector) => ({
    name: `connector.${connector.id}`,
    namespace: { name: connector.id, description: connector.description },
    tools: catalog.flatMap((tool): Array<ToolRegistration> => {
      if (tool.connector !== connector.id) {
        return [];
      }
      const schema = parseJsonObject(tool.inputSchemaJson);
      const saysWhy = takesReason(tool);
      return [
        {
          name: toolName(tool),
          description:
            `[${connector.id}${tool.gate === "approve" ? ", needs owner approval" : ""}] ${tool.description}`.slice(
              0,
              1024,
            ),
          parameters: saysWhy ? withReason(schema) : schema,
          deferred: true,
          replay: tool.read ? "safe" : "unsafe",
          async execute(args, api, context) {
            if (!isJsonObject(args)) {
              return {
                output: [{ type: "text", text: "Arguments must be a JSON object." }],
                isError: true,
              };
            }
            const { reason, rest } = saysWhy ? reasonIn(args) : { rest: args };
            return call(tool, rest, api, context, reason);
          },
        },
      ];
    }),
  }));
}
