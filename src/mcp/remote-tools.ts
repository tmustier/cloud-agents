import { SANDBOX_SIZES, SIZE_CHOICES } from "../sandbox-size.ts";
import type { JsonObject } from "@earendil-works/pi-durable";
import { askLines, askView } from "../ask-view.ts";
import { parseWorkspaceChanges } from "../changes.ts";
import { head, shortened } from "../clip.ts";
import { formatError, isJsonObject, isJsonValue } from "../parse.ts";
import type { JsonValue } from "../parse.ts";
import { formatFleetTree } from "../protocol.ts";
import type { AgentRecord, AgentRunState } from "../protocol.ts";
import { parseQueryResult, SESSIONS_SCHEMA } from "../session-query.ts";
import { parseSharing } from "../sharing.ts";
import { PART_SIZE } from "../upload-parts.ts";
import { createPrompts, SECURITY_DOC_SUMMARY } from "./prompts.ts";
import { imageResult, isValidRasterImage, jsonResult, textResult } from "./protocol.ts";
import type {
  McpCallContext,
  McpPromptDefinition,
  McpResourceDefinition,
  McpResourceTemplateDefinition,
  McpToolDefinition,
} from "./protocol.ts";
import { assertNoRawSecretArgs, frameUntrustedText, wrapUntrustedData } from "./redaction.ts";

export type ApiResponse = {
  status: number;
  headers: Headers;
  body: Uint8Array;
};

export type LocalApiHooks = {
  readLocalFile(localPath: string): Promise<{ bytes: Uint8Array; name: string }>;
  writeDownloadFile(filename: string, bytes: Uint8Array): Promise<string>;
  readValueFromCmd(command: string): Promise<string>;
  readGithubToken(): Promise<string>;
  readAuthJson(provider: string, authPath?: string): Promise<JsonObject>;
  saveTokenToFile(tokenId: string, rawToken: string): Promise<string>;
  repoDir?: string;
};

export type ApiClient = {
  baseUrl(): string | undefined;
  isLocal: boolean;
  request(
    method: string,
    path: string,
    options?: {
      json?: unknown;
      body?: Uint8Array;
      contentType?: string;
      headers?: Record<string, string>;
      timeoutMs?: number;
    },
  ): Promise<ApiResponse>;
  local?: LocalApiHooks;
};

export type RemoteSurfaceOptions = {
  allowApprovals?: boolean;
};

export type RemoteSurface = {
  tools: Array<McpToolDefinition>;
  resources: Array<McpResourceDefinition>;
  resourceTemplates: Array<McpResourceTemplateDefinition>;
  prompts: Array<McpPromptDefinition>;
};

const TEXT_DECODER = new TextDecoder();
const TEXT_ENCODER = new TextEncoder();

// agent-default (not a user rule): 2026-12-30 — default caps keep local coding-agent context bounded.
const DEFAULT_TRANSCRIPT_TAIL = 40;
const MAX_TRANSCRIPT_TAIL = 200;
const MAX_TRANSCRIPT_ENTRY_CHARS = 4000;
const DEFAULT_DIFF_CHARS = 30_000;
const DEFAULT_EGRESS_LIMIT = 50;
const MAX_EGRESS_LIMIT = 500;
const DEFAULT_FILE_BYTES = 100_000;
const MAX_INLINE_IMAGE_BYTES = 2 * 1024 * 1024;
const DEFAULT_JOB_LOG_BYTES = 32_000;
const DEFAULT_SQL_CELL_CHARS = 1500;
const DEFAULT_SQL_TOTAL_CHARS = 50_000;
const DEFAULT_WAIT_MS = 60_000;
const MAX_WAIT_MS = 300_000;
const SINGLE_WAIT_MS = 25_000;
const WHOLE_UPLOAD_LIMIT = 5 * 1024 * 1024;

const FORBIDDEN_RAW_SECRET_ARGS = [
  "value",
  "secret",
  "secretValue",
  "token",
  "apiKey",
  "key",
  "password",
  "botToken",
  "signingSecret",
  "appSecret",
  "card",
  "cardNumber",
  "number",
  "cvv",
  "code",
  "accessToken",
  "refreshToken",
];

function encodePathSegment(value: string, label = "identifier"): string {
  if (
    value === "" ||
    value === "." ||
    value === ".." ||
    value.includes("/") ||
    value.includes("\\") ||
    value.includes("\0")
  ) {
    throw new Error(`Invalid ${label}: path traversal or separator characters are not allowed`);
  }
  return encodeURIComponent(value);
}

function hasControlChars(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) {
      return true;
    }
  }
  return false;
}

function str(args: JsonObject, key: string): string | undefined {
  const value = args[key];
  return typeof value === "string" ? value : undefined;
}

function needStr(args: JsonObject, key: string): string {
  const value = str(args, key);
  if (value === undefined || value.trim() === "") {
    throw new Error(`${key} is required`);
  }
  return value.trim();
}

function bool(args: JsonObject, key: string): boolean | undefined {
  const value = args[key];
  return typeof value === "boolean" ? value : undefined;
}

function int(args: JsonObject, key: string): number | undefined {
  const value = args[key];
  return typeof value === "number" && Number.isSafeInteger(value) ? value : undefined;
}

function strArray(args: JsonObject, key: string): Array<string> | undefined {
  const value = args[key];
  if (value === undefined) {
    return undefined;
  }
  if (!Array.isArray(value) || !value.every((item) => typeof item === "string")) {
    throw new Error(`${key} must be an array of strings`);
  }
  return value;
}

function obj(args: JsonObject, key: string): JsonObject | undefined {
  const value = args[key];
  if (value === undefined) {
    return undefined;
  }
  if (!isJsonObject(value)) {
    throw new Error(`${key} must be a JSON object`);
  }
  return value;
}

function bytesToBase64(bytes: Uint8Array): string {
  return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString("base64");
}

function base64ToBytes(encoded: string): Uint8Array {
  return new Uint8Array(Buffer.from(encoded, "base64"));
}

async function apiJson(
  api: ApiClient,
  method: string,
  path: string,
  body?: unknown,
  timeoutMs?: number,
): Promise<{ status: number; data: JsonValue | undefined }> {
  const response = await api.request(method, path, {
    ...(body !== undefined && { json: body }),
    ...(timeoutMs !== undefined && { timeoutMs }),
  });
  const text = TEXT_DECODER.decode(response.body);
  let parsed: unknown;
  try {
    parsed = text === "" ? undefined : JSON.parse(text);
  } catch {
    if (!response.status || response.status >= 400) {
      throw new Error(`${method} ${path}: HTTP ${response.status} ${shortened(text, 300)}`);
    }
    throw new Error(`${method} ${path}: HTTP ${response.status}, expected JSON from the Worker.`);
  }
  if (response.status >= 400) {
    const errorText =
      isJsonObject(parsed) && typeof parsed["error"] === "string" ? parsed["error"] : text;
    throw new Error(`${method} ${path}: ${response.status} ${errorText}`);
  }
  if (parsed === undefined) {
    return { status: response.status, data: undefined };
  }
  if (!isJsonValue(parsed)) {
    throw new Error(`${method} ${path}: invalid JSON response`);
  }
  return { status: response.status, data: parsed };
}

async function apiObject(
  api: ApiClient,
  method: string,
  path: string,
  body?: unknown,
): Promise<JsonObject> {
  const { data } = await apiJson(api, method, path, body);
  if (!isJsonObject(data)) {
    throw new Error(`${method} ${path}: expected JSON object`);
  }
  return data;
}

async function apiArray(api: ApiClient, method: string, path: string): Promise<Array<JsonObject>> {
  const { data } = await apiJson(api, method, path);
  if (!Array.isArray(data)) {
    throw new Error(`${method} ${path}: expected JSON array`);
  }
  return data.filter(isJsonObject);
}

function toAgentRecord(row: JsonObject): AgentRecord {
  const status = row["status"];
  const parsedStatus: AgentRunState =
    status === "running" ||
    status === "waiting_approval" ||
    status === "idle" ||
    status === "failed" ||
    status === "stopped"
      ? status
      : "idle";
  const record: AgentRecord = {
    id: String(row["id"] ?? ""),
    owner: String(row["owner"] ?? ""),
    requester: String(row["requester"] ?? row["owner"] ?? ""),
    name: String(row["name"] ?? ""),
    task: String(row["task"] ?? ""),
    model: String(row["model"] ?? ""),
    createdAt: typeof row["createdAt"] === "number" ? row["createdAt"] : 0,
    status: parsedStatus,
    sandbox: row["sandbox"] === true,
    pendingApprovals: typeof row["pendingApprovals"] === "number" ? row["pendingApprovals"] : 0,
    usageInput: typeof row["usageInput"] === "number" ? row["usageInput"] : 0,
    usageOutput: typeof row["usageOutput"] === "number" ? row["usageOutput"] : 0,
    usageCost: typeof row["usageCost"] === "number" ? row["usageCost"] : 0,
    updatedAt: typeof row["updatedAt"] === "number" ? row["updatedAt"] : 0,
  };
  if (typeof row["parentId"] === "string") {
    record.parentId = row["parentId"];
  }
  const need = row["needsYou"];
  if (need === "approval" || need === "question" || need === "failure") {
    record.needsYou = need;
  }
  if (typeof row["activity"] === "string") {
    record.activity = row["activity"];
  }
  if (typeof row["archivedAt"] === "number") {
    record.archivedAt = row["archivedAt"];
  }
  const sharing = parseSharing(row["sharing"]);
  if (sharing !== undefined && sharing !== "private") {
    record.sharing = sharing;
  }
  if (row["access"] === "view" || row["access"] === "prompt") {
    record.access = row["access"];
  }
  return record;
}

async function resolveProjectId(api: ApiClient, nameOrId: string): Promise<string> {
  const payload = await apiObject(api, "GET", "/projects");
  const list = Array.isArray(payload["projects"]) ? payload["projects"].filter(isJsonObject) : [];
  const found = list.find(
    (project) =>
      project["id"] === nameOrId ||
      String(project["name"] ?? "").toLowerCase() === nameOrId.toLowerCase(),
  );
  if (found === undefined || typeof found["id"] !== "string") {
    throw new Error(`No project matching "${nameOrId}".`);
  }
  return found["id"];
}

function renderFleetTree(records: ReadonlyArray<AgentRecord>): string {
  const entries = formatFleetTree(records);
  if (entries.length === 0) {
    return "";
  }
  return entries
    .map(({ agent, depth }) => {
      const indent = "  ".repeat(depth);
      const flags = [
        agent.status,
        ...(agent.needsYou ? [`needs:${agent.needsYou}`] : []),
        ...(agent.archivedAt !== undefined ? ["archived"] : []),
        ...(agent.sharing !== undefined ? [`shared:${agent.sharing}`] : []),
      ].join(", ");
      return `${indent}- ${agent.name} (${agent.id}) [${flags}] ${agent.model}`;
    })
    .join("\n");
}

function summarizeTranscript(raw: JsonValue | undefined, tailCount: number) {
  const entries: ReadonlyArray<JsonValue> = Array.isArray(raw) ? raw : [];
  const total = entries.length;
  const boundedTail = Math.max(1, Math.min(tailCount, MAX_TRANSCRIPT_TAIL));
  const start = Math.max(0, total - boundedTail);
  const slice = entries.slice(start).map((entry, idx): JsonValue => {
    const serialized = JSON.stringify(entry);
    if (serialized.length <= MAX_TRANSCRIPT_ENTRY_CHARS) {
      return entry;
    }
    return {
      index: start + idx,
      truncated: true,
      originalChars: serialized.length,
      preview: head(serialized, MAX_TRANSCRIPT_ENTRY_CHARS),
    };
  });
  return {
    totalEntries: total,
    returnedFrom: start,
    returnedCount: slice.length,
    truncated: start > 0,
    entries: slice,
  };
}

function summarizeChanges(raw: JsonObject, maxChars: number) {
  const state = typeof raw["state"] === "string" ? raw["state"] : "unknown";
  const sent = Array.isArray(raw["sent"]) ? raw["sent"] : [];
  if (state !== "live" && state !== "saved") {
    return { state, sent };
  }
  const capturedAt = typeof raw["capturedAt"] === "number" ? raw["capturedAt"] : 0;
  let parsed;
  try {
    parsed = parseWorkspaceChanges(JSON.stringify(raw), capturedAt);
  } catch {
    return { state, sent };
  }
  let usedChars = 0;
  let truncated = false;
  const repos = parsed.repos.map((repo) => ({
    path: repo.path,
    ...(repo.branch !== undefined && { branch: repo.branch }),
    files: repo.files.map((file) => {
      let patch = file.patch;
      let patchTruncated = false;
      if (patch !== undefined) {
        const remaining = maxChars - usedChars;
        if (remaining <= 0) {
          patch = undefined;
          patchTruncated = true;
          truncated = true;
        } else if (patch.length > remaining) {
          patch = head(patch, remaining);
          patchTruncated = true;
          truncated = true;
        }
        usedChars += patch?.length ?? 0;
      }
      return {
        path: file.path,
        ...(file.from !== undefined && { from: file.from }),
        status: file.status,
        additions: file.additions,
        deletions: file.deletions,
        ...(file.binary === true && { binary: true }),
        ...(file.omitted === true && { omitted: true }),
        ...(patchTruncated && { patchTruncated: true }),
        ...(patch !== undefined && { patch }),
      };
    }),
  }));
  return {
    state,
    capturedAt: parsed.capturedAt,
    moreFiles: parsed.more,
    truncated,
    ...(Array.isArray(raw["branches"]) && { branches: raw["branches"] }),
    repos,
    sent,
  };
}

async function waitForOperation(
  api: ApiClient,
  agentId: string,
  operationId: string,
  requestedTimeoutMs: number | undefined,
  sendProgress?: (progress: number, total?: number, message?: string) => Promise<void>,
) {
  const maxWait = api.isLocal ? MAX_WAIT_MS : 60_000;
  const totalBudget = Math.max(
    1000,
    Math.min(requestedTimeoutMs ?? (api.isLocal ? DEFAULT_WAIT_MS : 25_000), maxWait),
  );
  const deadline = Date.now() + totalBudget;
  let step = 0;

  for (;;) {
    const remaining = Math.max(1000, deadline - Date.now());
    const chunk = Math.min(remaining, SINGLE_WAIT_MS);
    const { status, data } = await apiJson(
      api,
      "GET",
      `/agents/${encodePathSegment(agentId, "agentId")}/wait/${encodePathSegment(operationId, "operationId")}?timeout=${chunk}`,
      undefined,
      chunk + 10_000,
    );
    const body = isJsonObject(data) ? data : {};
    if (status !== 202 && body["status"] !== "running") {
      return {
        agentId,
        operationId,
        state: typeof body["status"] === "string" ? body["status"] : "done",
        result: body,
      };
    }
    const agentStatus = await apiObject(
      api,
      "GET",
      `/agents/${encodePathSegment(agentId, "agentId")}`,
    ).catch(() => undefined);
    const needsYou =
      typeof agentStatus?.["needsYou"] === "string" ? agentStatus["needsYou"] : undefined;
    if (needsYou === "approval") {
      return {
        agentId,
        operationId,
        state: "waiting_approval",
        needsYou: "approval",
        pendingApprovals: agentStatus?.["pendingApprovals"] ?? 1,
        note: "Agent is paused waiting for owner approval. Inspect with approvals_list.",
      };
    }
    if (needsYou === "question") {
      return {
        agentId,
        operationId,
        state: "waiting_question",
        needsYou: "question",
        note: "Agent asked the owner a question. Inspect with agent_inspect and answer via agent_send(action='answer').",
      };
    }
    step++;
    if (sendProgress !== undefined) {
      const activity =
        typeof agentStatus?.["activity"] === "string" ? agentStatus["activity"] : "running";
      await sendProgress(step, undefined, `Agent ${agentId}: ${activity}`);
    }
    if (Date.now() >= deadline) {
      return {
        agentId,
        operationId,
        state: "timeout",
        note: `Still running after ${totalBudget} ms. Call agent_wait again to continue waiting.`,
        ...(agentStatus !== undefined && {
          status: agentStatus["status"],
          activity: agentStatus["activity"],
        }),
      };
    }
  }
}

function buildSettingsUrls(api: ApiClient) {
  const base = api.baseUrl()?.replace(/\/$/, "");
  return {
    ...(base !== undefined && {
      models: `${base}/settings/models`,
      secrets: `${base}/settings/secrets`,
      connections: `${base}/settings/connections`,
    }),
    cliCommands: {
      providerKey: "cloud-agents creds key <provider>",
      providerOAuth: "cloud-agents login <provider>",
      githubFromGh: "cloud-agents creds github",
      secretHost: "cloud-agents secrets set <NAME> --host <api.example.com> [--repo owner/name]",
      secretEnv: "cloud-agents secrets set <NAME> --env [--repo owner/name]",
      secretCard: "cloud-agents secrets set <NAME> --card",
      secretTyped: "cloud-agents secrets set <NAME> --typed",
      slack: "cloud-agents slack-config --bot-token <xoxb-...> --signing-secret <hex>",
    },
  };
}

function formatApprovalSummary(row: JsonObject) {
  const tool = typeof row["tool"] === "string" ? row["tool"] : "";
  const rawArgs = isJsonObject(row["arguments"]) ? row["arguments"] : {};
  const view = askView(tool, rawArgs);
  return {
    key: row["key"],
    agentId: row["agentId"],
    taskId: row["taskId"],
    tool,
    ...(row["createdAt"] !== undefined && { createdAt: row["createdAt"] }),
    ...(row["until"] !== undefined && { until: row["until"] }),
    ...(row["decision"] !== undefined && { decision: row["decision"] }),
    ...(row["withdrawnAt"] !== undefined && { withdrawnAt: row["withdrawnAt"] }),
    askView: view,
    summaryLines: askLines(view),
  };
}

function matchAgentResource(suffix: string) {
  const re = new RegExp(`^cloud-agents://agent/([^/]+)/${suffix}$`);
  return (uri: string): Record<string, string> | undefined => {
    const match = re.exec(uri);
    return match?.[1] ? { id: decodeURIComponent(match[1]) } : undefined;
  };
}

function encodeReposQuery(repos: ReadonlyArray<string> | undefined): string {
  if (repos === undefined || repos.length === 0) {
    return "";
  }
  const params = new URLSearchParams();
  for (const repo of repos) {
    params.append("repo", repo);
  }
  return `?${params.toString()}`;
}

/** Creates the Worker-backed tools, 8 remote resources, and 6 prompts shared by stdio and Worker HTTP MCP. */
export function createRemoteSurface(
  api: ApiClient,
  options: RemoteSurfaceOptions = {},
): RemoteSurface {
  const approvalsDisabled = (ctx?: McpCallContext): boolean =>
    options.allowApprovals === false || ctx?.noApprovals === true;

  const tools: Array<McpToolDefinition> = [
    {
      name: "agents_list",
      title: "List agents",
      description:
        "List cloud and runner agents as a fleet tree with optional filtering by archived, shared, project, status, needsYou, or full-text search query.",
      inputSchema: {
        type: "object",
        properties: {
          includeArchived: { type: "boolean", description: "Include archived agents." },
          includeShared: {
            type: "boolean",
            description: "Include agents shared by other workspace members.",
          },
          project: { type: "string", description: "Filter by project id or name." },
          status: {
            type: "string",
            enum: ["running", "waiting_approval", "idle", "failed", "stopped"],
          },
          needsYou: { type: "string", enum: ["approval", "question", "failure"] },
          query: {
            type: "string",
            description: "Optional full-text search across tasks and transcripts.",
          },
          limit: {
            type: "integer",
            minimum: 1,
            maximum: 500,
            description: "Max agents returned (default 100).",
          },
        },
        additionalProperties: false,
      },
      annotations: {
        title: "List agents",
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
      handler: async (args) => {
        const includeArchived = bool(args, "includeArchived") === true;
        const includeShared = bool(args, "includeShared") === true;
        const projectFilter = str(args, "project");
        const statusFilter = str(args, "status");
        const needsFilter = str(args, "needsYou");
        const query = str(args, "query")?.trim();
        const limit = Math.max(1, Math.min(int(args, "limit") ?? 100, 500));

        const params = new URLSearchParams();
        if (includeArchived) {
          params.set("all", "1");
        }
        if (includeShared) {
          params.set("shared", "1");
        }
        const qs = params.size > 0 ? `?${params.toString()}` : "";
        const [fetchedRows, searchResult, resolvedProjectId] = await Promise.all([
          apiArray(api, "GET", `/agents${qs}`),
          query !== undefined && query !== ""
            ? apiObject(api, "GET", `/search?q=${encodeURIComponent(query)}&tasks=include`)
            : Promise.resolve(undefined),
          projectFilter !== undefined && projectFilter !== ""
            ? resolveProjectId(api, projectFilter).catch(() => projectFilter)
            : Promise.resolve(undefined),
        ]);
        let rows = fetchedRows;

        let searchMatches: JsonObject | undefined;
        if (searchResult !== undefined) {
          searchMatches = searchResult;
          const ids = new Set<string>();
          if (Array.isArray(searchResult["ids"])) {
            for (const item of searchResult["ids"]) {
              if (typeof item === "string") {
                ids.add(item);
              }
            }
          }
          if (Array.isArray(searchResult["found"])) {
            for (const item of searchResult["found"]) {
              if (isJsonObject(item) && typeof item["id"] === "string") {
                ids.add(item["id"]);
              } else if (typeof item === "string") {
                ids.add(item);
              }
            }
          }
          rows = rows.filter((row) => typeof row["id"] === "string" && ids.has(row["id"]));
        }

        if (resolvedProjectId !== undefined) {
          rows = rows.filter((row) => row["project"] === resolvedProjectId);
        }
        if (statusFilter !== undefined) {
          rows = rows.filter((row) => row["status"] === statusFilter);
        }
        if (needsFilter !== undefined) {
          rows = rows.filter((row) => row["needsYou"] === needsFilter);
        }

        const total = rows.length;
        const limited = rows.slice(0, limit);
        const tree = renderFleetTree(limited.map(toAgentRecord));

        return jsonResult({
          total,
          returned: limited.length,
          truncated: total > limited.length,
          tree,
          agents: limited,
          ...(searchMatches !== undefined && {
            search: wrapUntrustedData("search", searchMatches, { query: query ?? "" }),
          }),
        });
      },
    },
    {
      name: "agent_inspect",
      title: "Inspect agent",
      description:
        "Read-only inspection of one agent: status, bounded transcript, workspace changes (never wakes sandbox), usage, watches, schedules, egress, timeline entries, since-asked, or sandbox files (requires wakeSandbox: true).",
      inputSchema: {
        type: "object",
        properties: {
          agentId: { type: "string", description: "Agent id." },
          include: {
            type: "array",
            items: {
              type: "string",
              enum: [
                "status",
                "transcript",
                "changes",
                "usage",
                "watches",
                "schedules",
                "egress",
                "entries",
                "since_asked",
                "sandbox_files",
              ],
            },
            description: 'Sections to include (default: ["status", "usage"]).',
          },
          transcriptTail: {
            type: "integer",
            minimum: 1,
            maximum: 200,
            description: "Number of most recent transcript entries to return (default 40).",
          },
          throughEntry: {
            type: "integer",
            minimum: 1,
            description: 'Entry id cursor for "entries" pagination.',
          },
          maxDiffChars: {
            type: "integer",
            minimum: 1000,
            maximum: 100_000,
            description: "Character budget for workspace diff patches (default 30000).",
          },
          egressLimit: {
            type: "integer",
            minimum: 1,
            maximum: 500,
            description: "Max egress entries (default 50).",
          },
          wakeSandbox: {
            type: "boolean",
            description: 'Must be true to include "sandbox_files", which wakes a stopped sandbox.',
          },
        },
        required: ["agentId"],
        additionalProperties: false,
      },
      annotations: {
        title: "Inspect agent",
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
      handler: async (args) => {
        const agentId = needStr(args, "agentId");
        const encodedId = encodePathSegment(agentId, "agentId");
        const sections = strArray(args, "include") ?? ["status", "usage"];
        const transcriptTail = int(args, "transcriptTail") ?? DEFAULT_TRANSCRIPT_TAIL;
        const throughEntry = int(args, "throughEntry");
        const maxDiffChars = int(args, "maxDiffChars") ?? DEFAULT_DIFF_CHARS;
        const egressLimit = Math.max(
          1,
          Math.min(int(args, "egressLimit") ?? DEFAULT_EGRESS_LIMIT, MAX_EGRESS_LIMIT),
        );
        const wakeSandbox = bool(args, "wakeSandbox") === true;

        const validSections = new Set([
          "status",
          "transcript",
          "changes",
          "usage",
          "watches",
          "schedules",
          "egress",
          "entries",
          "since_asked",
          "sandbox_files",
        ]);
        for (const section of sections) {
          if (!validSections.has(section)) {
            throw new Error(`Unknown inspect section: ${section}`);
          }
          if (section === "sandbox_files" && !wakeSandbox) {
            throw new Error(
              'Including "sandbox_files" wakes a stopped sandbox. Pass wakeSandbox: true to confirm.',
            );
          }
        }
        const entries = await Promise.all(
          sections.map(async (section): Promise<[string, unknown]> => {
            switch (section) {
              case "status":
                return ["status", await apiObject(api, "GET", `/agents/${encodedId}`)];
              case "transcript": {
                const { data } = await apiJson(api, "GET", `/agents/${encodedId}/transcript`);
                return [
                  "transcript",
                  wrapUntrustedData("transcript", summarizeTranscript(data, transcriptTail), {
                    agentId,
                  }),
                ];
              }
              case "changes": {
                const raw = await apiObject(api, "GET", `/agents/${encodedId}/changes`);
                return [
                  "changes",
                  wrapUntrustedData("changes", summarizeChanges(raw, maxDiffChars), { agentId }),
                ];
              }
              case "usage":
                return ["usage", (await apiJson(api, "GET", `/agents/${encodedId}/usage`)).data];
              case "watches":
                return [
                  "watches",
                  (await apiJson(api, "GET", `/agents/${encodedId}/watches`)).data,
                ];
              case "schedules":
                return [
                  "schedules",
                  (await apiJson(api, "GET", `/agents/${encodedId}/schedules`)).data,
                ];
              case "egress":
                return [
                  "egress",
                  (await apiJson(api, "GET", `/agents/${encodedId}/egress?limit=${egressLimit}`))
                    .data,
                ];
              case "entries": {
                const path =
                  throughEntry !== undefined
                    ? `/agents/${encodedId}/entries?through=${throughEntry}`
                    : `/agents/${encodedId}/snapshot`;
                const { data } = await apiJson(api, "GET", path);
                return ["entries", wrapUntrustedData("entries", data, { agentId })];
              }
              case "since_asked": {
                const { data } = await apiJson(api, "GET", `/agents/${encodedId}/since-asked`);
                return ["since_asked", wrapUntrustedData("since_asked", data, { agentId })];
              }
              case "sandbox_files": {
                const { data } = await apiJson(api, "GET", `/agents/${encodedId}/files`);
                return ["sandbox_files", wrapUntrustedData("sandbox_files", data, { agentId })];
              }
              default:
                throw new Error(`Unknown inspect section: ${section}`);
            }
          }),
        );
        return jsonResult(Object.fromEntries([["agentId", agentId], ...entries]));
      },
    },
    {
      name: "agent_start",
      title: "Start agent",
      description:
        "Start a new cloud sandbox or paired runner agent. Resolves project by name or id, optionally validates model, and supports bounded waiting.",
      inputSchema: {
        type: "object",
        properties: {
          task: { type: "string", description: "Initial task prompt for the agent." },
          name: { type: "string" },
          model: {
            type: "string",
            description: "provider/model id (see workspace_overview models).",
          },
          speed: { type: "string", enum: ["standard", "fast", "ultrafast"] },
          thinking: {
            type: "string",
            enum: ["off", "minimal", "low", "medium", "high", "xhigh", "max", "persistent"],
          },
          project: { type: "string", description: "Project name or id." },
          repo: { type: "string", description: "GitHub repository owner/name[@branch]." },
          target: { type: "string", description: '"sandbox" or "runner:<id>".' },
          sandboxProvider: { type: "string", enum: ["cloudflare", "e2b", "sailbox"] },
          sandboxSize: {
            type: "string",
            enum: [...SANDBOX_SIZES],
            description: "Memory of its sandbox; 8gb has 4 CPUs and 16gb has 8, for large builds.",
          },
          cwd: { type: "string", description: "Working directory (for runner targets)." },
          allowedDomains: {
            type: "array",
            items: { type: "string" },
            description: "Allowed outbound egress domains (empty blocks all internet).",
          },
          noInternet: { type: "boolean", description: "Shorthand for allowedDomains: []." },
          network: { type: "string", description: '"on", "off", or a paired runner id.' },
          profile: { type: "string", description: "Saved Chrome profile name." },
          files: { type: "array", items: { type: "string" }, description: "Uploaded R2 file ids." },
          sharing: { type: "string", enum: ["private", "view", "prompt"] },
          parentId: { type: "string" },
          requestId: { type: "string", description: "Idempotency key." },
          wait: { type: "boolean", description: "Wait for the initial turn to finish (bounded)." },
          waitTimeoutMs: { type: "integer", minimum: 1000, maximum: 300_000 },
        },
        additionalProperties: false,
      },
      annotations: {
        title: "Start agent",
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: true,
      },
      handler: async (args, ctx) => {
        const payload: JsonObject = {};
        const task = str(args, "task");
        if (task !== undefined) {
          payload["task"] = task;
        }
        for (const key of [
          "name",
          "model",
          "speed",
          "thinking",
          "repo",
          "target",
          "sandboxProvider",
          "sandboxSize",
          "cwd",
          "network",
          "profile",
          "sharing",
          "parentId",
        ]) {
          const val = str(args, key);
          if (val !== undefined) {
            payload[key] = val;
          }
        }
        const project = str(args, "project");
        if (project !== undefined) {
          payload["project"] = await resolveProjectId(api, project);
        }
        const noInternet = bool(args, "noInternet") === true;
        const allowedDomains = strArray(args, "allowedDomains");
        if (noInternet && allowedDomains !== undefined && allowedDomains.length > 0) {
          throw new Error("Cannot combine noInternet: true with non-empty allowedDomains");
        }
        if (noInternet) {
          payload["allowedDomains"] = [];
        } else if (allowedDomains !== undefined) {
          payload["allowedDomains"] = allowedDomains;
        }
        const files = strArray(args, "files");
        if (files !== undefined) {
          payload["files"] = files;
        }
        const requestId = str(args, "requestId");
        if (requestId !== undefined) {
          payload["requestId"] = requestId;
        }

        const started = await apiObject(api, "POST", "/agents", payload);
        const agentId = typeof started["id"] === "string" ? started["id"] : "";
        const operationId =
          typeof started["operationId"] === "string" ? started["operationId"] : undefined;

        if (bool(args, "wait") === true && agentId !== "" && operationId !== undefined) {
          const waited = await waitForOperation(
            api,
            agentId,
            operationId,
            int(args, "waitTimeoutMs"),
            ctx.sendProgress,
          );
          return jsonResult({ ...started, wait: waited });
        }
        return jsonResult(started);
      },
    },
    {
      name: "agent_send",
      title: "Send to agent",
      description:
        "Send a steering or queued message to an agent, submit structured answers to open ask_owner questions, skip asks, retry the last failure, or compact context.",
      inputSchema: {
        type: "object",
        properties: {
          agentId: { type: "string" },
          action: {
            type: "string",
            enum: ["message", "answer", "skip_asks", "retry", "compact"],
            description: 'Action to perform (default: "message").',
          },
          text: { type: "string", description: 'Message text (for action "message").' },
          steer: {
            type: "boolean",
            description: "Default true: steer after current tool round. False queues until idle.",
          },
          answers: {
            type: "array",
            description: 'Structured answers for action "answer": [{ question, answer }].',
            items: { type: "object" },
          },
          skipIds: {
            type: "array",
            items: { type: "string" },
            description: 'Question ids to skip for action "skip_asks".',
          },
          files: { type: "array", items: { type: "string" }, description: "Uploaded R2 file ids." },
          requestId: {
            type: "string",
            description: "Idempotency key (sent as id: mcp:<requestId>).",
          },
          wait: { type: "boolean", description: "Wait for delivery operation to settle." },
          waitTimeoutMs: { type: "integer", minimum: 1000, maximum: 300_000 },
        },
        required: ["agentId"],
        additionalProperties: false,
      },
      annotations: {
        title: "Send to agent",
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: true,
      },
      handler: async (args, ctx) => {
        const agentId = needStr(args, "agentId");
        const encodedId = encodePathSegment(agentId, "agentId");
        const action = str(args, "action") ?? "message";

        if (action === "skip_asks") {
          const ids = strArray(args, "skipIds");
          if (ids === undefined || ids.length === 0) {
            throw new Error("skipIds is required for skip_asks");
          }
          return jsonResult(await apiObject(api, "POST", `/agents/${encodedId}/skip`, { ids }));
        }
        if (action === "retry") {
          return jsonResult(await apiObject(api, "POST", `/agents/${encodedId}/retry`, {}));
        }
        if (action === "compact") {
          return jsonResult(await apiObject(api, "POST", `/agents/${encodedId}/compact`, {}));
        }

        const payload: JsonObject = {
          steer: bool(args, "steer") ?? true,
        };
        const requestId = str(args, "requestId");
        if (requestId !== undefined) {
          payload["id"] = requestId.startsWith("mcp:") ? requestId : `mcp:${requestId}`;
        }
        const files = strArray(args, "files");
        if (files !== undefined) {
          payload["files"] = files;
        }
        if (action === "answer") {
          const answers = args["answers"];
          if (!Array.isArray(answers) || answers.length === 0) {
            throw new Error("answers array is required for action 'answer'");
          }
          payload["answers"] = answers;
        } else {
          const text = str(args, "text");
          if (text === undefined || text === "") {
            throw new Error("text is required for action 'message'");
          }
          payload["text"] = text;
        }

        const receipt = await apiObject(api, "POST", `/agents/${encodedId}/messages`, payload);
        const operationId =
          typeof receipt["operationId"] === "string" ? receipt["operationId"] : undefined;

        if (bool(args, "wait") === true && operationId !== undefined) {
          const waited = await waitForOperation(
            api,
            agentId,
            operationId,
            int(args, "waitTimeoutMs"),
            ctx.sendProgress,
          );
          return jsonResult({ ...receipt, wait: waited });
        }
        return jsonResult(receipt);
      },
    },
    {
      name: "agent_wait",
      title: "Wait for agent",
      description:
        "Bounded long-poll for an agent operation. Emits progress notifications and returns early with structured state if the agent pauses for approval or asks a question.",
      inputSchema: {
        type: "object",
        properties: {
          agentId: { type: "string" },
          operationId: { type: "string" },
          timeoutMs: {
            type: "integer",
            minimum: 1000,
            maximum: 300_000,
            description: "Total wait budget in ms (default 60000 local, 25000 remote).",
          },
        },
        required: ["agentId", "operationId"],
        additionalProperties: false,
      },
      annotations: {
        title: "Wait for agent",
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
      handler: async (args, ctx) => {
        const agentId = needStr(args, "agentId");
        const operationId = needStr(args, "operationId");
        const waited = await waitForOperation(
          api,
          agentId,
          operationId,
          int(args, "timeoutMs"),
          ctx.sendProgress,
        );
        return jsonResult(waited);
      },
    },
    {
      name: "agent_lifecycle",
      title: "Control agent lifecycle",
      description:
        "Abort a run, stop an agent (or its tree), archive or restore it, checkpoint or stop its sandbox, or switch to the previous workspace backup.",
      inputSchema: {
        type: "object",
        properties: {
          agentId: { type: "string" },
          action: {
            type: "string",
            enum: [
              "abort",
              "stop",
              "archive",
              "restore",
              "checkpoint_sandbox",
              "stop_sandbox",
              "use_previous_backup",
            ],
          },
          tree: { type: "boolean", description: 'For "stop": also stop child agents.' },
          stops: { type: "boolean", description: 'For "archive": stop busy agents first.' },
          ends: {
            type: "array",
            items: { type: "string" },
            description: 'For "archive": acknowledged schedules/watches/portals to end.',
          },
        },
        required: ["agentId", "action"],
        additionalProperties: false,
      },
      annotations: {
        title: "Control agent lifecycle",
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: false,
        openWorldHint: false,
      },
      handler: async (args) => {
        const agentId = needStr(args, "agentId");
        const encodedId = encodePathSegment(agentId, "agentId");
        const action = needStr(args, "action");
        switch (action) {
          case "abort":
            return jsonResult(await apiObject(api, "POST", `/agents/${encodedId}/abort`, {}));
          case "stop":
            return jsonResult(
              await apiObject(api, "POST", `/agents/${encodedId}/stop`, {
                ...(bool(args, "tree") !== undefined && { tree: bool(args, "tree") }),
              }),
            );
          case "archive": {
            const ends = strArray(args, "ends");
            return jsonResult(
              await apiObject(api, "POST", `/agents/${encodedId}/archive`, {
                ...(bool(args, "stops") !== undefined && { stops: bool(args, "stops") }),
                ...(ends !== undefined && { ends }),
              }),
            );
          }
          case "restore":
            return jsonResult(await apiObject(api, "POST", `/agents/${encodedId}/restore`, {}));
          case "checkpoint_sandbox":
            return jsonResult(
              await apiObject(api, "POST", `/agents/${encodedId}/checkpoint-sandbox`, {}),
            );
          case "stop_sandbox":
            return jsonResult(
              await apiObject(api, "POST", `/agents/${encodedId}/stop-sandbox`, {}),
            );
          case "use_previous_backup":
            return jsonResult(
              await apiObject(api, "POST", `/agents/${encodedId}/use-previous-backup`, {}),
            );
          default:
            throw new Error(`Unknown lifecycle action: ${action}`);
        }
      },
    },
    {
      name: "agent_configure",
      title: "Configure agent",
      description:
        "Update an agent's name, model/thinking/speed, project, sharing, Chrome profile, network route, pinned flag, seen cursor, or snooze (later).",
      inputSchema: {
        type: "object",
        properties: {
          agentId: { type: "string" },
          name: { type: "string" },
          model: { type: "string" },
          thinking: { type: "string" },
          speed: { type: "string" },
          project: { type: ["string", "null"], description: "Project name/id, or null to clear." },
          sharing: { type: "string", enum: ["private", "view", "prompt"] },
          profile: { type: ["string", "null"], description: "Saved Chrome profile name, or null." },
          network: { type: "string", description: '"on", "off", or runner id.' },
          pinned: { type: "boolean" },
          seenThrough: { type: "integer", minimum: 0 },
          later: {
            description: 'Unix ms timestamp in the future, "news", or null to clear.',
          },
        },
        required: ["agentId"],
        additionalProperties: false,
      },
      annotations: {
        title: "Configure agent",
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
      handler: async (args) => {
        const agentId = needStr(args, "agentId");
        const encodedId = encodePathSegment(agentId, "agentId");
        const results: JsonObject = { agentId };

        const name = str(args, "name");
        const model = str(args, "model");
        const thinking = str(args, "thinking");
        const speed = str(args, "speed");
        const hasProject = Object.hasOwn(args, "project");
        const rawProject = args["project"];
        if (hasProject && rawProject !== null && typeof rawProject !== "string") {
          throw new Error("project must be a string or null");
        }
        const sharing = str(args, "sharing");
        const hasProfile = Object.hasOwn(args, "profile");
        const rawProfile = args["profile"];
        if (hasProfile && rawProfile !== null && typeof rawProfile !== "string") {
          throw new Error("profile must be a string or null");
        }
        const network = str(args, "network");
        const pinned = bool(args, "pinned");
        const seenThrough = int(args, "seenThrough");
        const hasLater = Object.hasOwn(args, "later");

        const tasks: Array<Promise<void>> = [];
        if (name !== undefined) {
          tasks.push(
            apiObject(api, "POST", `/agents/${encodedId}/name`, { name }).then((res) => {
              results["name"] = res;
            }),
          );
        }
        if (model !== undefined || thinking !== undefined || speed !== undefined) {
          tasks.push(
            apiObject(api, "POST", `/agents/${encodedId}/settings`, {
              ...(model !== undefined && { model }),
              ...(thinking !== undefined && { thinking }),
              ...(speed !== undefined && { speed }),
            }).then((res) => {
              results["settings"] = res;
            }),
          );
        }
        if (hasProject) {
          tasks.push(
            (async () => {
              const projectId =
                rawProject === null ? null : await resolveProjectId(api, String(rawProject));
              results["project"] = await apiObject(api, "POST", `/agents/${encodedId}/project`, {
                project: projectId,
              });
            })(),
          );
        }
        if (sharing !== undefined) {
          tasks.push(
            apiObject(api, "POST", `/agents/${encodedId}/sharing`, { sharing }).then((res) => {
              results["sharing"] = res;
            }),
          );
        }
        if (hasProfile || network !== undefined) {
          tasks.push(
            (async () => {
              if (hasProfile) {
                results["profile"] = await apiObject(api, "PUT", `/agents/${encodedId}/profile`, {
                  profile: rawProfile,
                });
              }
              if (network !== undefined) {
                results["network"] = await apiObject(api, "PUT", `/agents/${encodedId}/network`, {
                  route: network,
                });
              }
            })(),
          );
        }
        if (pinned !== undefined) {
          tasks.push(
            apiObject(api, "POST", `/agents/${encodedId}/pin`, { pinned }).then((res) => {
              results["pinned"] = res;
            }),
          );
        }
        if (seenThrough !== undefined) {
          tasks.push(
            apiObject(api, "POST", `/agents/${encodedId}/seen`, { through: seenThrough }).then(
              (res) => {
                results["seen"] = res;
              },
            ),
          );
        }
        if (hasLater) {
          tasks.push(
            apiObject(api, "POST", `/agents/${encodedId}/later`, { until: args["later"] }).then(
              (res) => {
                results["later"] = res;
              },
            ),
          );
        }
        if (tasks.length === 0) {
          throw new Error("Provide at least one configuration field to update.");
        }
        await Promise.all(tasks);
        return jsonResult(results);
      },
    },
    {
      name: "agent_automations",
      title: "Manage agent automations",
      description:
        "Manage an agent's schedules (stop, run, pause, resume), watches (stop), and preview portals (open, close).",
      inputSchema: {
        type: "object",
        properties: {
          agentId: { type: "string" },
          kind: { type: "string", enum: ["schedule", "watch", "portal"] },
          action: {
            type: "string",
            enum: ["stop", "run", "pause", "resume", "open", "close"],
          },
          target: {
            description: "Schedule id (string), watch url (string), or portal port (integer).",
          },
        },
        required: ["agentId", "kind", "action", "target"],
        additionalProperties: false,
      },
      annotations: {
        title: "Manage agent automations",
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: true,
      },
      handler: async (args) => {
        const agentId = needStr(args, "agentId");
        const encodedId = encodePathSegment(agentId, "agentId");
        const kind = needStr(args, "kind");
        const action = needStr(args, "action");
        const target = args["target"];

        if (kind === "schedule") {
          if (typeof target !== "string" || target === "") {
            throw new Error("target must be a schedule id string");
          }
          if (!["stop", "run", "pause", "resume"].includes(action)) {
            throw new Error("schedule action must be stop, run, pause, or resume");
          }
          return jsonResult(
            await apiObject(api, "POST", `/agents/${encodedId}/schedules`, { [action]: target }),
          );
        }
        if (kind === "watch") {
          if (action !== "stop" || typeof target !== "string" || target === "") {
            throw new Error("watch requires action='stop' and target watch url");
          }
          return jsonResult(
            await apiObject(api, "POST", `/agents/${encodedId}/watches`, { stop: target }),
          );
        }
        if (kind === "portal") {
          const port =
            typeof target === "number"
              ? target
              : typeof target === "string" && /^\d+$/.test(target)
                ? Number(target)
                : undefined;
          if (port === undefined || !Number.isSafeInteger(port)) {
            throw new Error("portal target must be a port number");
          }
          if (action !== "open" && action !== "close") {
            throw new Error("portal action must be open or close");
          }
          return jsonResult(
            await apiObject(api, "POST", `/agents/${encodedId}/portals`, { [action]: port }),
          );
        }
        throw new Error(`Unknown automation kind: ${kind}`);
      },
    },
    {
      name: "files_read",
      title: "Read stored files",
      description:
        "List R2 files, read one file (bounded text or inline image block), or fetch an embedded transcript entry image. Never writes to disk; use files_download on local stdio to save bytes.",
      inputSchema: {
        type: "object",
        properties: {
          action: { type: "string", enum: ["list", "get", "entry_image"] },
          agentId: { type: "string" },
          fileId: { type: "string" },
          entryId: { type: "integer", minimum: 1 },
          imageIndex: { type: "integer", minimum: 0 },
          maxBytes: {
            type: "integer",
            minimum: 1024,
            maximum: 2_000_000,
            description: "Max inline bytes to return (default 100000).",
          },
        },
        required: ["action"],
        additionalProperties: false,
      },
      annotations: {
        title: "Read stored files",
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
      handler: async (args) => {
        const action = needStr(args, "action");
        if (action === "list") {
          const agentId = str(args, "agentId");
          const qs = agentId ? `?agentId=${encodeURIComponent(agentId)}` : "";
          return jsonResult(await apiArray(api, "GET", `/files${qs}`));
        }
        const maxBytes = Math.max(
          1024,
          Math.min(int(args, "maxBytes") ?? DEFAULT_FILE_BYTES, MAX_INLINE_IMAGE_BYTES),
        );
        let path: string;
        const provenance: Record<string, string | number> = {};
        if (action === "get") {
          const fileId = needStr(args, "fileId");
          const agentId = str(args, "agentId");
          path = `/files/${encodePathSegment(fileId, "fileId")}${agentId ? `?agent=${encodeURIComponent(agentId)}` : ""}`;
          provenance["fileId"] = fileId;
        } else if (action === "entry_image") {
          const agentId = needStr(args, "agentId");
          const entryId = int(args, "entryId");
          const imageIndex = int(args, "imageIndex") ?? 0;
          if (entryId === undefined) {
            throw new Error("entryId is required for entry_image");
          }
          path = `/agents/${encodePathSegment(agentId, "agentId")}/entries/${entryId}/images/${imageIndex}`;
          provenance["agentId"] = agentId;
          provenance["entryId"] = entryId;
          provenance["imageIndex"] = imageIndex;
        } else {
          throw new Error(`Unknown files_read action: ${action}`);
        }

        const response = await api.request("GET", path);
        if (response.status >= 400) {
          throw new Error(
            `GET ${path}: ${response.status} ${shortened(TEXT_DECODER.decode(response.body), 300)}`,
          );
        }
        const contentType = response.headers.get("content-type") ?? "application/octet-stream";
        const baseMime = (contentType.split(";")[0] ?? "").trim().toLowerCase();
        if (
          response.body.byteLength <= MAX_INLINE_IMAGE_BYTES &&
          isValidRasterImage(response.body, baseMime)
        ) {
          return imageResult(
            bytesToBase64(response.body),
            baseMime,
            `Image (${response.body.byteLength} bytes, ${baseMime})`,
          );
        }
        const truncated = response.body.byteLength > maxBytes;
        const slice = truncated ? response.body.subarray(0, maxBytes) : response.body;
        const isText =
          contentType.startsWith("text/") ||
          contentType.includes("json") ||
          contentType.includes("xml") ||
          contentType.includes("javascript") ||
          contentType.includes("yaml");
        return jsonResult(
          wrapUntrustedData(
            "file",
            {
              contentType,
              totalBytes: response.body.byteLength,
              returnedBytes: slice.byteLength,
              truncated,
              ...(isText ? { text: TEXT_DECODER.decode(slice) } : { base64: bytesToBase64(slice) }),
            },
            provenance,
          ),
        );
      },
    },
    ...(api.isLocal
      ? ([
          {
            name: "files_download",
            title: "Download stored file locally",
            description:
              "Download an R2 file or embedded transcript entry image into the confined .cloud-agents-downloads directory on local stdio. Never overwrites existing files or follows symlinks.",
            inputSchema: {
              type: "object",
              properties: {
                action: { type: "string", enum: ["get", "entry_image"] },
                filename: {
                  type: "string",
                  description:
                    "Target filename inside .cloud-agents-downloads (no path separators or '..').",
                },
                agentId: { type: "string" },
                fileId: { type: "string" },
                entryId: { type: "integer", minimum: 1 },
                imageIndex: { type: "integer", minimum: 0 },
              },
              required: ["action", "filename"],
              additionalProperties: false,
            },
            annotations: {
              title: "Download stored file locally",
              readOnlyHint: false,
              destructiveHint: false,
              idempotentHint: false,
              openWorldHint: false,
            },
            handler: async (args) => {
              if (api.local === undefined) {
                throw new Error("files_download is only available on the local stdio MCP server.");
              }
              const action = needStr(args, "action");
              const filename = needStr(args, "filename");
              if (
                filename === "." ||
                filename === ".." ||
                filename.includes("/") ||
                filename.includes("\\") ||
                hasControlChars(filename)
              ) {
                throw new Error(`Invalid download filename: ${JSON.stringify(filename)}`);
              }
              let path: string;
              if (action === "get") {
                const fileId = needStr(args, "fileId");
                const agentId = str(args, "agentId");
                path = `/files/${encodePathSegment(fileId, "fileId")}${agentId ? `?agent=${encodeURIComponent(agentId)}` : ""}`;
              } else if (action === "entry_image") {
                const agentId = needStr(args, "agentId");
                const entryId = int(args, "entryId");
                const imageIndex = int(args, "imageIndex") ?? 0;
                if (entryId === undefined) {
                  throw new Error("entryId is required for entry_image");
                }
                path = `/agents/${encodePathSegment(agentId, "agentId")}/entries/${entryId}/images/${imageIndex}`;
              } else {
                throw new Error(`Unknown files_download action: ${action}`);
              }

              const response = await api.request("GET", path);
              if (response.status >= 400) {
                throw new Error(
                  `GET ${path}: ${response.status} ${shortened(TEXT_DECODER.decode(response.body), 300)}`,
                );
              }
              const contentType =
                response.headers.get("content-type") ?? "application/octet-stream";
              const saved = await api.local.writeDownloadFile(filename, response.body);
              return jsonResult({
                savedTo: saved,
                bytes: response.body.byteLength,
                contentType,
              });
            },
          },
        ] satisfies Array<McpToolDefinition>)
      : []),
    {
      name: "files_write",
      title: "Upload or delete files",
      description:
        "Upload a file to R2 (from localPath on local stdio or inline content/base64, using multipart upload for files >5 MiB) or delete an R2 file.",
      inputSchema: {
        type: "object",
        properties: {
          action: { type: "string", enum: ["upload", "delete"] },
          name: { type: "string", description: "Filename (required for inline upload)." },
          localPath: { type: "string", description: "Local file path to upload (stdio only)." },
          content: { type: "string", description: "UTF-8 inline text content." },
          base64: { type: "string", description: "Base64-encoded binary content." },
          contentType: {
            type: "string",
            description: "MIME type (default application/octet-stream or text/plain).",
          },
          agentId: {
            type: "string",
            description: "Optional target agent id to attach the upload to.",
          },
          fileId: { type: "string", description: 'File id to delete (for action "delete").' },
        },
        required: ["action"],
        additionalProperties: false,
      },
      annotations: {
        title: "Upload or delete files",
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: false,
        openWorldHint: false,
      },
      handler: async (args) => {
        const action = needStr(args, "action");
        if (action === "delete") {
          const fileId = needStr(args, "fileId");
          return jsonResult(
            await apiObject(api, "DELETE", `/files/${encodePathSegment(fileId, "fileId")}`),
          );
        }
        if (action !== "upload") {
          throw new Error(`Unknown files_write action: ${action}`);
        }
        const localPath = str(args, "localPath");
        const content = str(args, "content");
        const base64 = str(args, "base64");
        let bytes: Uint8Array;
        let name = str(args, "name");
        let contentType = str(args, "contentType");

        if (localPath !== undefined) {
          if (api.local === undefined) {
            throw new Error("localPath upload is only available on the local stdio MCP server.");
          }
          const loaded = await api.local.readLocalFile(localPath);
          bytes = loaded.bytes;
          name ??= loaded.name;
          contentType ??= "application/octet-stream";
        } else if (content !== undefined) {
          bytes = TEXT_ENCODER.encode(content);
          contentType ??= "text/plain; charset=utf-8";
        } else if (base64 !== undefined) {
          bytes = base64ToBytes(base64);
          contentType ??= "application/octet-stream";
        } else {
          throw new Error("Provide localPath (stdio), content, or base64 for upload");
        }
        if (name === undefined || name.trim() === "") {
          throw new Error("name is required for upload");
        }
        const agentId = str(args, "agentId");
        const agentParam = agentId ? `&agent=${encodeURIComponent(agentId)}` : "";

        if (bytes.byteLength <= WHOLE_UPLOAD_LIMIT) {
          const response = await api.request(
            "POST",
            `/files?name=${encodeURIComponent(name)}${agentParam}`,
            {
              body: bytes,
              contentType,
              headers: { "content-length": String(bytes.byteLength) },
            },
          );
          const text = TEXT_DECODER.decode(response.body);
          if (response.status >= 400) {
            throw new Error(`POST /files: ${response.status} ${text}`);
          }
          return jsonResult(JSON.parse(text));
        }

        const begun = await apiObject(
          api,
          "POST",
          `/files/parts?name=${encodeURIComponent(name)}&size=${bytes.byteLength}${agentParam}`,
        );
        const id = String(begun["id"]);
        const upload = String(begun["upload"]);
        const partSize = typeof begun["partSize"] === "number" ? begun["partSize"] : PART_SIZE;
        const chunks: Array<{ partNum: number; chunk: Uint8Array }> = [];
        for (
          let offset = 0, partNum = 1;
          offset < bytes.byteLength;
          offset += partSize, partNum++
        ) {
          chunks.push({
            partNum,
            chunk: bytes.subarray(offset, Math.min(offset + partSize, bytes.byteLength)),
          });
        }
        const parts: Array<{ part: number; etag: string }> = Array.from({ length: chunks.length });
        let nextIndex = 0;
        const encodedFileId = encodePathSegment(id, "fileId");
        const encodedUpload = encodeURIComponent(upload);
        // agent-default (not a user rule): 2027-01-01 — concurrent multipart file upload chunks.
        await Promise.all(
          Array.from({ length: Math.min(4, chunks.length) }, async () => {
            for (;;) {
              const index = nextIndex;
              nextIndex += 1;
              const entry = chunks[index];
              if (entry === undefined) {
                return;
              }
              const { partNum, chunk } = entry;
              const partRes = await api.request(
                "PUT",
                `/files/${encodedFileId}/parts/${partNum}?upload=${encodedUpload}${agentParam}`,
                {
                  body: chunk,
                  contentType: "application/octet-stream",
                  headers: { "content-length": String(chunk.byteLength) },
                },
              );
              const partText = TEXT_DECODER.decode(partRes.body);
              if (partRes.status >= 400) {
                throw new Error(`PUT part ${partNum}: ${partRes.status} ${partText}`);
              }
              const partJson: unknown = JSON.parse(partText);
              if (!isJsonObject(partJson) || typeof partJson["etag"] !== "string") {
                throw new Error(`Invalid part ${partNum} response`);
              }
              parts[index] = { part: partNum, etag: partJson["etag"] };
            }
          }),
        );
        return jsonResult(
          await apiObject(
            api,
            "POST",
            `/files/${encodePathSegment(id, "fileId")}/whole?upload=${encodeURIComponent(upload)}${agentParam}`,
            { parts },
          ),
        );
      },
    },
    {
      name: "sessions_sql",
      title: "Query agent transcripts (SQL)",
      description:
        "Run read-only SQLite SQL across all agent transcripts, messages, tool calls, turns, feedback, sandbox events, and app events. Omit query to return the schema.",
      inputSchema: {
        type: "object",
        properties: {
          query: {
            type: "string",
            description: "Read-only SQLite SELECT or WITH...SELECT query. Omit to inspect schema.",
          },
          maxCellChars: { type: "integer", minimum: 100, maximum: 10_000 },
          maxTotalChars: { type: "integer", minimum: 2000, maximum: 100_000 },
        },
        additionalProperties: false,
      },
      annotations: {
        title: "Query agent transcripts (SQL)",
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
      handler: async (args) => {
        const query = str(args, "query")?.trim() ?? "";
        if (query === "") {
          return textResult(SESSIONS_SCHEMA);
        }
        const maxCellChars = int(args, "maxCellChars") ?? DEFAULT_SQL_CELL_CHARS;
        const maxTotalChars = int(args, "maxTotalChars") ?? DEFAULT_SQL_TOTAL_CHARS;
        const raw = await apiObject(api, "POST", "/sessions/sql", { query });
        const parsed = parseQueryResult(raw);

        let chars = 0;
        let clippedRows = false;
        const boundedRows: Array<Array<string | number | null>> = [];
        for (const row of parsed.rows) {
          const nextRow = row.map((cell) => {
            if (typeof cell !== "string" || cell.length <= maxCellChars) {
              return cell;
            }
            return `${head(cell, maxCellChars)}…`;
          });
          const rowChars = JSON.stringify(nextRow).length;
          if (chars + rowChars > maxTotalChars && boundedRows.length > 0) {
            clippedRows = true;
            break;
          }
          chars += rowChars;
          boundedRows.push(nextRow);
        }

        return jsonResult(
          wrapUntrustedData("sessions_sql", {
            columns: parsed.columns,
            rows: boundedRows,
            rowCount: boundedRows.length,
            totalReturnedRows: parsed.rows.length,
            truncated: parsed.truncated || clippedRows,
            ...(parsed.rowsRead !== undefined && { rowsRead: parsed.rowsRead }),
            ...(parsed.notFetched !== undefined && { notFetched: parsed.notFetched }),
          }),
        );
      },
    },
    {
      name: "say_route",
      title: "Route note via sorter",
      description:
        'Route a multi-topic note through the Worker\'s "Choose for me" sorter (POST /said) or move a routed part to another thread (POST /said/:key/:at).',
      inputSchema: {
        type: "object",
        properties: {
          action: { type: "string", enum: ["send", "move"] },
          key: { type: "string", description: "Idempotency key for this note." },
          text: { type: "string", description: 'Note text (for action "send").' },
          files: { type: "array", items: { type: "string" } },
          model: { type: "string" },
          thinking: { type: "string" },
          speed: { type: "string" },
          at: { type: "integer", minimum: 0, description: 'Part index (for action "move").' },
          to: {
            type: "string",
            description: 'Destination agent id, "new", or "none" (for "move").',
          },
          from: { type: "string", description: 'Previous agent id (optional for "move").' },
        },
        required: ["action", "key"],
        additionalProperties: false,
      },
      annotations: {
        title: "Route note via sorter",
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: true,
      },
      handler: async (args) => {
        const action = needStr(args, "action");
        const key = needStr(args, "key");
        if (action === "send") {
          const text = str(args, "text") ?? "";
          const files = strArray(args, "files");
          return jsonResult(
            await apiObject(api, "POST", "/said", {
              key,
              text,
              ...(files !== undefined && { files }),
              ...(str(args, "model") !== undefined && { model: str(args, "model") }),
              ...(str(args, "thinking") !== undefined && { thinking: str(args, "thinking") }),
              ...(str(args, "speed") !== undefined && { speed: str(args, "speed") }),
            }),
          );
        }
        if (action === "move") {
          const at = int(args, "at");
          const to = needStr(args, "to");
          if (at === undefined) {
            throw new Error("at (part index) is required for action 'move'");
          }
          return jsonResult(
            await apiObject(api, "POST", `/said/${encodePathSegment(key, "key")}/${at}`, {
              to,
              ...(str(args, "from") !== undefined && { from: str(args, "from") }),
            }),
          );
        }
        throw new Error(`Unknown say_route action: ${action}`);
      },
    },
    {
      name: "workspace_overview",
      title: "Workspace overview",
      description:
        "Consolidated read-only snapshot of the workspace: whoami, workspace members/sharing, projects, models, rate limits, sandbox provider, profiles, runners, repo setups, instructions, owner details, repositories, and Worker revision.",
      inputSchema: {
        type: "object",
        properties: {
          sections: {
            type: "array",
            items: {
              type: "string",
              enum: [
                "whoami",
                "workspace",
                "projects",
                "models",
                "limits",
                "sandbox_provider",
                "profiles",
                "runners",
                "setups",
                "instructions",
                "details",
                "repositories",
                "revision",
              ],
            },
            description:
              'Sections to fetch (default: ["whoami", "workspace", "projects", "models", "sandbox_provider", "runners", "revision"]).',
          },
        },
        additionalProperties: false,
      },
      annotations: {
        title: "Workspace overview",
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
      handler: async (args) => {
        const requested = strArray(args, "sections") ?? [
          "whoami",
          "workspace",
          "projects",
          "models",
          "sandbox_provider",
          "runners",
          "revision",
        ];
        const pathBySection = new Map<string, string>([
          ["whoami", "/whoami"],
          ["workspace", "/workspace"],
          ["projects", "/projects"],
          ["models", "/models"],
          ["limits", "/limits"],
          ["sandbox_provider", "/sandbox-provider"],
          ["profiles", "/profiles"],
          ["runners", "/runners"],
          ["setups", "/setups"],
          ["instructions", "/instructions"],
          ["details", "/details"],
          ["repositories", "/repositories"],
          ["revision", "/revision"],
        ]);
        const out = new Map<string, JsonValue | undefined>();
        const errors: Record<string, string> = {};
        await Promise.all(
          requested.map(async (section) => {
            const path = pathBySection.get(section);
            if (path === undefined) {
              throw new Error(`Unknown overview section: ${section}`);
            }
            try {
              out.set(section, (await apiJson(api, "GET", path)).data);
            } catch (error: unknown) {
              errors[section] = formatError(error);
            }
          }),
        );
        return jsonResult({
          ...(api.baseUrl() !== undefined && { url: api.baseUrl() }),
          ...Object.fromEntries(out),
          ...(Object.keys(errors).length > 0 && { errors }),
        });
      },
    },
    {
      name: "usage_and_bills",
      title: "Usage, bills, and egress reports",
      description:
        "Read usage reports, monthly bills, subscription limits, sandbox egress audit logs, or sandbox provider trial comparison reports.",
      inputSchema: {
        type: "object",
        properties: {
          report: {
            type: "string",
            enum: ["usage", "bills", "limits", "egress", "sandbox_trial"],
          },
          days: {
            type: "integer",
            minimum: 1,
            maximum: 999,
            description: 'Days for "usage" (default 30).',
          },
          month: { type: "string", description: 'YYYY-MM for "bills".' },
          kept: { type: "boolean", description: 'Use cached bills for "bills".' },
          agentId: { type: "string", description: 'Optional agent filter for "egress".' },
          limit: {
            type: "integer",
            minimum: 1,
            maximum: 500,
            description: 'Row limit for "egress" (default 100).',
          },
          from: { type: "integer", description: 'Start Unix ms for "sandbox_trial".' },
          to: { type: "integer", description: 'End Unix ms for "sandbox_trial".' },
        },
        required: ["report"],
        additionalProperties: false,
      },
      annotations: {
        title: "Usage, bills, and egress reports",
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
      handler: async (args) => {
        const report = needStr(args, "report");
        switch (report) {
          case "usage": {
            const days = int(args, "days") ?? 30;
            return jsonResult((await apiJson(api, "GET", `/usage-report?days=${days}`)).data);
          }
          case "bills": {
            const params = new URLSearchParams();
            const month = str(args, "month");
            if (month !== undefined) {
              params.set("month", month);
            }
            if (bool(args, "kept") === true) {
              params.set("kept", "1");
            }
            const qs = params.size > 0 ? `?${params.toString()}` : "";
            return jsonResult((await apiJson(api, "GET", `/bills${qs}`)).data);
          }
          case "limits":
            return jsonResult((await apiJson(api, "GET", "/limits")).data);
          case "egress": {
            const params = new URLSearchParams();
            const agentId = str(args, "agentId");
            const limit = Math.max(1, Math.min(int(args, "limit") ?? 100, MAX_EGRESS_LIMIT));
            if (agentId !== undefined) {
              params.set("agentId", agentId);
            }
            params.set("limit", String(limit));
            return jsonResult((await apiJson(api, "GET", `/egress?${params.toString()}`)).data);
          }
          case "sandbox_trial": {
            const from = int(args, "from");
            const to = int(args, "to") ?? Date.now();
            if (from === undefined) {
              throw new Error("from (Unix ms) is required for sandbox_trial");
            }
            const params = new URLSearchParams({ from: String(from), to: String(to) });
            return jsonResult(
              (await apiJson(api, "GET", `/sandbox-provider/trial/report?${params.toString()}`))
                .data,
            );
          }
          default:
            throw new Error(`Unknown report: ${report}`);
        }
      },
    },
    {
      name: "projects_manage",
      title: "Manage projects",
      description:
        "Create, update, or delete projects, or forget a cached repository fast-start setup snapshot.",
      inputSchema: {
        type: "object",
        properties: {
          action: { type: "string", enum: ["create", "update", "delete", "forget_setup"] },
          name: {
            type: "string",
            description: "Project name (for create, or lookup on update/delete).",
          },
          id: { type: "string", description: "Project id (optional lookup on update/delete)." },
          newName: { type: "string", description: "New project name (for update)." },
          repo: {
            type: ["string", "null"],
            description:
              "GitHub owner/name (or null to clear on update; required for forget_setup).",
          },
          sharing: {
            type: ["string", "null"],
            description: '"private", "view", "prompt", or null to follow workspace default.',
          },
          sandboxSize: {
            type: ["string", "null"],
            description: `Memory of its agents' sandboxes: ${SIZE_CHOICES.join(", ")}, or null for what they need. 8gb has 4 CPUs and 16gb has 8, for large builds.`,
          },
        },
        required: ["action"],
        additionalProperties: false,
      },
      annotations: {
        title: "Manage projects",
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: false,
        openWorldHint: false,
      },
      handler: async (args) => {
        const action = needStr(args, "action");
        if (action === "create") {
          const name = needStr(args, "name");
          return jsonResult(
            await apiObject(api, "POST", "/projects", {
              name,
              ...(typeof args["repo"] === "string" && { repo: args["repo"] }),
              ...(typeof args["sharing"] === "string" && { sharing: args["sharing"] }),
              ...(typeof args["sandboxSize"] === "string" && { sandboxSize: args["sandboxSize"] }),
            }),
          );
        }
        if (action === "update") {
          const lookup = str(args, "id") ?? needStr(args, "name");
          const id = await resolveProjectId(api, lookup);
          const payload: JsonObject = {};
          const newName = str(args, "newName");
          if (newName !== undefined) {
            payload["name"] = newName;
          }
          if (Object.hasOwn(args, "repo") && args["repo"] !== undefined) {
            payload["repo"] = args["repo"];
          }
          if (Object.hasOwn(args, "sharing") && args["sharing"] !== undefined) {
            payload["sharing"] = args["sharing"];
          }
          if (Object.hasOwn(args, "sandboxSize") && args["sandboxSize"] !== undefined) {
            payload["sandboxSize"] = args["sandboxSize"];
          }
          return jsonResult(
            await apiObject(api, "PUT", `/projects/${encodePathSegment(id, "projectId")}`, payload),
          );
        }
        if (action === "delete") {
          const lookup = str(args, "id") ?? needStr(args, "name");
          const id = await resolveProjectId(api, lookup);
          return jsonResult(
            await apiObject(api, "DELETE", `/projects/${encodePathSegment(id, "projectId")}`),
          );
        }
        if (action === "forget_setup") {
          const repo = needStr(args, "repo");
          const [owner, repoName, ...rest] = repo.split("/");
          if (!owner || !repoName || rest.length > 0) {
            throw new Error("repo must be owner/name");
          }
          return jsonResult(
            await apiObject(
              api,
              "DELETE",
              `/setups/${encodePathSegment(owner, "repo owner")}/${encodePathSegment(repoName, "repo name")}`,
            ),
          );
        }
        throw new Error(`Unknown projects_manage action: ${action}`);
      },
    },
    {
      name: "credentials_and_secrets_status",
      title: "Inspect credentials and secrets metadata",
      description:
        "Read-only inventory of stored provider credentials (types and expiry, never values), active OAuth/device logins, and user secrets metadata (repo scopes and delivery modes, never values).",
      inputSchema: {
        type: "object",
        properties: {
          repo: {
            type: "string",
            description: 'Optional owner/name filter for secrets (or "__global__" for unscoped).',
          },
        },
        additionalProperties: false,
      },
      annotations: {
        title: "Inspect credentials and secrets metadata",
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
      handler: async (args) => {
        const repo = str(args, "repo");
        const secretPath = repo ? `/secrets?repo=${encodeURIComponent(repo)}` : "/secrets";
        const [credentials, logins, secrets] = await Promise.all([
          apiJson(api, "GET", "/credentials").then((r) => r.data),
          apiJson(api, "GET", "/logins").then((r) => r.data),
          apiJson(api, "GET", secretPath).then((r) => r.data),
        ]);
        return jsonResult({ credentials, logins, secrets });
      },
    },
    {
      name: "credentials_and_secrets_manage",
      title: "Manage credentials and secrets safely",
      description:
        "Secret-safe credential and secret management. Accepts NO raw secret values. Supports OAuth/device-code login flows, local out-of-band uploads (gh auth token, auth.json, --value-cmd on stdio), handoff URLs for Worker Settings, non-secret metadata edits, and deletions.",
      inputSchema: {
        type: "object",
        properties: {
          action: {
            type: "string",
            enum: [
              "start_login",
              "poll_login",
              "answer_login",
              "cancel_login",
              "handoff_url",
              "delete_credential",
              "delete_secret",
              "remove_custom_provider",
              "update_secret_metadata",
              "upload_github_from_gh",
              "upload_from_auth_json",
              "upload_credential_via_cmd",
              "upload_secret_via_cmd",
              "upload_slack_via_cmd",
            ],
          },
          provider: { type: "string" },
          method: {
            type: "string",
            description: 'Optional login method (e.g. "link" for ChatGPT).',
          },
          loginId: { type: "string" },
          answer: {
            type: "string",
            description: "Non-secret OAuth redirect/prompt answer for answer_login.",
          },
          name: { type: "string", description: "Secret name or custom provider id." },
          repos: { type: "array", items: { type: "string" } },
          kind: { type: "string", enum: ["proxy", "env", "typed", "card"] },
          hosts: { type: "array", items: { type: "string" } },
          header: { type: "string" },
          basicUser: { type: "string" },
          billing: { type: "string" },
          approve: { type: "boolean" },
          authPath: { type: "string", description: "Path to pi-ai auth.json (stdio only)." },
          valueCmd: {
            type: "string",
            description:
              "Local shell command whose stdout supplies the secret (stdio only; never echoed).",
          },
          botTokenCmd: {
            type: "string",
            description: "Local shell command printing Slack xoxb- bot token (stdio only).",
          },
          signingSecretCmd: {
            type: "string",
            description: "Local shell command printing Slack signing secret (stdio only).",
          },
        },
        required: ["action"],
        additionalProperties: false,
      },
      annotations: {
        title: "Manage credentials and secrets safely",
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: false,
        openWorldHint: true,
      },
      handler: async (args, ctx) => {
        assertNoRawSecretArgs(args, FORBIDDEN_RAW_SECRET_ARGS);
        const action = needStr(args, "action");

        switch (action) {
          case "start_login": {
            const provider = needStr(args, "provider");
            const method = str(args, "method");
            return jsonResult(
              await apiObject(api, "POST", "/logins", {
                provider,
                ...(method !== undefined && { method }),
              }),
            );
          }
          case "poll_login": {
            const loginId = needStr(args, "loginId");
            return jsonResult(
              await apiObject(api, "GET", `/logins/${encodePathSegment(loginId, "loginId")}`),
            );
          }
          case "answer_login": {
            const loginId = needStr(args, "loginId");
            const answer = needStr(args, "answer");
            return jsonResult(
              await apiObject(api, "POST", `/logins/${encodePathSegment(loginId, "loginId")}`, {
                answer,
              }),
            );
          }
          case "cancel_login": {
            const loginId = needStr(args, "loginId");
            return jsonResult(
              await apiObject(api, "DELETE", `/logins/${encodePathSegment(loginId, "loginId")}`),
            );
          }
          case "handoff_url":
            return jsonResult({
              note: "Complete secret entry directly in the Worker Settings UI or via hidden-prompt CLI commands so raw secrets stay out of model context.",
              ...buildSettingsUrls(api),
            });
          case "delete_credential": {
            const provider = needStr(args, "provider");
            return jsonResult(
              await apiObject(
                api,
                "DELETE",
                `/credentials/${encodePathSegment(provider, "provider")}`,
              ),
            );
          }
          case "remove_custom_provider": {
            const id = str(args, "name") ?? needStr(args, "provider");
            return jsonResult(
              await apiObject(api, "DELETE", `/providers/${encodePathSegment(id, "provider")}`),
            );
          }
          case "delete_secret": {
            const name = needStr(args, "name");
            const repos = strArray(args, "repos");
            return jsonResult(
              await apiObject(
                api,
                "DELETE",
                `/secrets/${encodePathSegment(name, "name")}${encodeReposQuery(repos)}`,
              ),
            );
          }
          case "update_secret_metadata": {
            if (
              approvalsDisabled(ctx) &&
              Object.hasOwn(args, "approve") &&
              args["approve"] !== undefined
            ) {
              throw new Error(
                "Changing secret approval settings is disabled when --no-approvals is active.",
              );
            }
            const name = needStr(args, "name");
            const repos = strArray(args, "repos");
            const use = buildSecretUse(args);
            return jsonResult(
              await apiObject(
                api,
                "PUT",
                `/secrets/${encodePathSegment(name, "name")}${encodeReposQuery(repos)}`,
                { use },
              ),
            );
          }
          case "upload_github_from_gh": {
            if (api.local === undefined) {
              throw new Error(
                "upload_github_from_gh requires the local stdio MCP server. Use handoff_url instead.",
              );
            }
            const token = await api.local.readGithubToken();
            return jsonResult(
              await apiObject(api, "PUT", "/credentials/github", { type: "api_key", key: token }),
            );
          }
          case "upload_from_auth_json": {
            if (api.local === undefined) {
              throw new Error(
                "upload_from_auth_json requires the local stdio MCP server. Use start_login or handoff_url instead.",
              );
            }
            const provider = needStr(args, "provider");
            const credential = await api.local.readAuthJson(provider, str(args, "authPath"));
            return jsonResult(
              await apiObject(
                api,
                "PUT",
                `/credentials/${encodePathSegment(provider, "provider")}`,
                credential,
              ),
            );
          }
          case "upload_credential_via_cmd": {
            if (api.local === undefined) {
              throw new Error(
                "upload_credential_via_cmd requires the local stdio MCP server. Use handoff_url instead.",
              );
            }
            const provider = needStr(args, "provider");
            const valueCmd = needStr(args, "valueCmd");
            const key = await api.local.readValueFromCmd(valueCmd);
            return jsonResult(
              await apiObject(
                api,
                "PUT",
                `/credentials/${encodePathSegment(provider, "provider")}`,
                {
                  type: "api_key",
                  key,
                },
              ),
            );
          }
          case "upload_secret_via_cmd": {
            if (api.local === undefined) {
              throw new Error(
                "upload_secret_via_cmd requires the local stdio MCP server. Use handoff_url instead.",
              );
            }
            if (approvalsDisabled(ctx) && bool(args, "approve") === false) {
              throw new Error(
                "Disabling secret approval is disabled when --no-approvals is active.",
              );
            }
            const name = needStr(args, "name");
            const valueCmd = needStr(args, "valueCmd");
            const repos = strArray(args, "repos");
            const value = await api.local.readValueFromCmd(valueCmd);
            const use = buildSecretUse(args);
            return jsonResult(
              await apiObject(
                api,
                "PUT",
                `/secrets/${encodePathSegment(name, "name")}${encodeReposQuery(repos)}`,
                { value, ...(use !== undefined && { use }) },
              ),
            );
          }
          case "upload_slack_via_cmd": {
            if (api.local === undefined) {
              throw new Error(
                "upload_slack_via_cmd requires the local stdio MCP server. Use handoff_url instead.",
              );
            }
            const botTokenCmd = needStr(args, "botTokenCmd");
            const signingSecretCmd = needStr(args, "signingSecretCmd");
            const [botToken, signingSecret] = await Promise.all([
              api.local.readValueFromCmd(botTokenCmd),
              api.local.readValueFromCmd(signingSecretCmd),
            ]);
            const [botRes, signRes] = await Promise.all([
              apiObject(api, "PUT", "/credentials/slack-bot", { type: "api_key", key: botToken }),
              apiObject(api, "PUT", "/credentials/slack-signing", {
                type: "api_key",
                key: signingSecret,
              }),
            ]);
            return jsonResult({ ok: true, slackBot: botRes, slackSigning: signRes });
          }
          default:
            throw new Error(`Unknown credentials_and_secrets_manage action: ${action}`);
        }
      },
    },
    {
      name: "connectors_read",
      title: "Inspect MCP connectors",
      description:
        "List configured connectors and their status, search the built-in service directory, inspect offered tools (with approval badges), or list connected accounts.",
      inputSchema: {
        type: "object",
        properties: {
          action: { type: "string", enum: ["list", "directory", "tools", "accounts"] },
          query: { type: "string", description: 'Filter query for "directory".' },
          connectorId: { type: "string", description: 'Connector id (for "accounts").' },
        },
        required: ["action"],
        additionalProperties: false,
      },
      annotations: {
        title: "Inspect MCP connectors",
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
      handler: async (args) => {
        const action = needStr(args, "action");
        switch (action) {
          case "list":
            return jsonResult((await apiJson(api, "GET", "/connectors")).data);
          case "directory": {
            const { data } = await apiJson(api, "GET", "/connectors/directory");
            const query = str(args, "query")?.trim().toLowerCase();
            if (query && Array.isArray(data)) {
              const words = query.split(/\s+/).filter(Boolean);
              const matched = data.filter((entry) => {
                const hay = JSON.stringify(entry).toLowerCase();
                return words.every((word) => hay.includes(word));
              });
              return jsonResult({ count: matched.length, services: matched });
            }
            return jsonResult(data);
          }
          case "tools":
            return jsonResult((await apiJson(api, "GET", "/connectors/tools")).data);
          case "accounts": {
            const connectorId = needStr(args, "connectorId");
            return jsonResult(
              (
                await apiJson(
                  api,
                  "GET",
                  `/connectors/${encodePathSegment(connectorId, "connectorId")}/accounts`,
                )
              ).data,
            );
          }
          default:
            throw new Error(`Unknown connectors_read action: ${action}`);
        }
      },
    },
    {
      name: "connectors_manage",
      title: "Manage MCP connectors",
      description:
        "Add a directory or custom MCP connector, change access mode (read/write/open), initiate OAuth sign-in (returns browser authUrl; local stdio also supports keyCmd/appSecretCmd without passing raw secrets), add an account, connect/disconnect Gmail sender, or disconnect.",
      inputSchema: {
        type: "object",
        properties: {
          action: {
            type: "string",
            enum: [
              "add",
              "set_access",
              "connect",
              "add_account",
              "connect_sender",
              "disconnect_sender",
              "disconnect",
            ],
          },
          id: { type: "string", description: "Connector id." },
          service: { type: "string", description: 'Directory service id (for "add").' },
          account: {
            type: "string",
            description: 'Account label for additional account (for "add").',
          },
          url: { type: "string", description: 'Custom MCP HTTPS URL (for "add").' },
          auth: { type: "string", enum: ["oauth", "bearer"] },
          access: { type: "string", enum: ["read", "write", "open"] },
          description: { type: "string" },
          keyCmd: {
            type: "string",
            description: "Local shell command printing bearer API key (stdio only).",
          },
          appId: {
            type: "string",
            description: "OAuth client ID for connectors needing your own app.",
          },
          appSecretCmd: {
            type: "string",
            description: "Local shell command printing OAuth client secret (stdio only).",
          },
        },
        required: ["action", "id"],
        additionalProperties: false,
      },
      annotations: {
        title: "Manage MCP connectors",
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: false,
        openWorldHint: true,
      },
      handler: async (args, ctx) => {
        assertNoRawSecretArgs(args, FORBIDDEN_RAW_SECRET_ARGS);
        const action = needStr(args, "action");
        const id = needStr(args, "id");
        const encodedId = encodePathSegment(id, "connectorId");

        switch (action) {
          case "add": {
            if (approvalsDisabled(ctx)) {
              const access = str(args, "access");
              const hasTarget =
                str(args, "url") !== undefined || str(args, "service") !== undefined;
              if (!hasTarget || access !== "read") {
                throw new Error(
                  'Adding a connector without explicit access="read" (or updating an existing connector\'s access) is disabled when --no-approvals is active.',
                );
              }
            }
            const payload: JsonObject = {};
            for (const field of ["service", "account", "url", "auth", "access", "description"]) {
              const val = str(args, field);
              if (val !== undefined) {
                payload[field] = val;
              }
            }
            return jsonResult(await apiObject(api, "PUT", `/connectors/${encodedId}`, payload));
          }
          case "set_access": {
            if (approvalsDisabled(ctx)) {
              throw new Error(
                "connectors_manage set_access is disabled when --no-approvals is active.",
              );
            }
            const access = needStr(args, "access");
            return jsonResult(await apiObject(api, "PUT", `/connectors/${encodedId}`, { access }));
          }
          case "connect": {
            const payload: JsonObject = {};
            const keyCmd = str(args, "keyCmd");
            if (keyCmd !== undefined) {
              if (api.local === undefined) {
                throw new Error("keyCmd is only supported on the local stdio MCP server.");
              }
              payload["key"] = await api.local.readValueFromCmd(keyCmd);
            }
            const appId = str(args, "appId");
            const appSecretCmd = str(args, "appSecretCmd");
            if (appId !== undefined || appSecretCmd !== undefined) {
              if (appId === undefined || appSecretCmd === undefined) {
                throw new Error("Provide both appId and appSecretCmd together.");
              }
              if (api.local === undefined) {
                throw new Error("appSecretCmd is only supported on the local stdio MCP server.");
              }
              payload["app"] = {
                id: appId,
                secret: await api.local.readValueFromCmd(appSecretCmd),
              };
            }
            return jsonResult(await apiObject(api, "POST", `/connectors/${encodedId}`, payload));
          }
          case "add_account":
            return jsonResult(
              await apiObject(api, "POST", `/connectors/${encodedId}/accounts`, {}),
            );
          case "connect_sender": {
            const payload: JsonObject = {};
            const appId = str(args, "appId");
            const appSecretCmd = str(args, "appSecretCmd");
            if (appId !== undefined && appSecretCmd !== undefined) {
              if (api.local === undefined) {
                throw new Error("appSecretCmd is only supported on the local stdio MCP server.");
              }
              payload["app"] = {
                id: appId,
                secret: await api.local.readValueFromCmd(appSecretCmd),
              };
            }
            return jsonResult(
              await apiObject(api, "POST", `/connectors/${encodedId}/sender`, payload),
            );
          }
          case "disconnect_sender":
            return jsonResult(await apiObject(api, "DELETE", `/connectors/${encodedId}/sender`));
          case "disconnect":
            return jsonResult(await apiObject(api, "DELETE", `/connectors/${encodedId}`));
          default:
            throw new Error(`Unknown connectors_manage action: ${action}`);
        }
      },
    },
    {
      name: "approvals_list",
      title: "List approval cards",
      description:
        "List pending (or all recent) owner approval cards with human-readable summaries (askView) and exact (key, agentId, taskId) tuples.",
      inputSchema: {
        type: "object",
        properties: {
          includeResolved: { type: "boolean", description: "Include recently resolved approvals." },
        },
        additionalProperties: false,
      },
      annotations: {
        title: "List approval cards",
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
      handler: async (args) => {
        const all = bool(args, "includeResolved") === true;
        const rows = await apiArray(api, "GET", all ? "/approvals?all=1" : "/approvals");
        return jsonResult({
          count: rows.length,
          approvals: rows.map(formatApprovalSummary),
        });
      },
    },
    {
      name: "approvals_decide",
      title: "Approve or refuse a gated call",
      description:
        "Approve or refuse a pending approval card. Requires the exact (key, agentId, taskId) tuple from approvals_list, plus optional refusal reason or email edit.",
      inputSchema: {
        type: "object",
        properties: {
          key: { type: "string", description: "Full 64-hex approval key from approvals_list." },
          agentId: { type: "string", description: "Agent id from approvals_list." },
          taskId: { type: "string", description: "Task id from approvals_list." },
          allow: { type: "boolean", description: "true to approve and run, false to refuse." },
          reason: {
            type: "string",
            description: "Optional reason shown to the agent when refusing.",
          },
          edit: {
            type: "object",
            description:
              "Optional email edits when approving an email card (subject, body, to, cc, bcc).",
          },
        },
        required: ["key", "agentId", "taskId", "allow"],
        additionalProperties: false,
      },
      annotations: {
        title: "Approve or refuse a gated call",
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: false,
        openWorldHint: true,
      },
      isApprovalDecision: true,
      handler: async (args, ctx) => {
        if (approvalsDisabled(ctx)) {
          throw new Error("approvals_decide is disabled when --no-approvals is active.");
        }
        const key = needStr(args, "key");
        const agentId = needStr(args, "agentId");
        const taskId = needStr(args, "taskId");
        const allow = bool(args, "allow");
        if (allow === undefined) {
          throw new Error("allow (boolean) is required");
        }
        const reason = str(args, "reason");
        const edit = obj(args, "edit");
        return jsonResult(
          await apiObject(api, "POST", `/approvals/${encodePathSegment(key, "key")}`, {
            allow,
            agentId,
            taskId,
            ...(reason !== undefined && { reason }),
            ...(edit !== undefined && { edit }),
          }),
        );
      },
    },
    {
      name: "jobs_read",
      title: "Inspect scheduled jobs",
      description:
        "List scheduled jobs, inspect one job's spec and recent runs, read bounded run logs, or view job watches.",
      inputSchema: {
        type: "object",
        properties: {
          action: { type: "string", enum: ["list", "show", "log", "watches"] },
          name: { type: "string", description: 'Job name (required for "show" and "log").' },
          runId: { type: "string", description: 'Optional specific run id (for "log").' },
          maxBytes: {
            type: "integer",
            minimum: 1024,
            maximum: 200_000,
            description: "Max log bytes to return (default 32000).",
          },
        },
        required: ["action"],
        additionalProperties: false,
      },
      annotations: {
        title: "Inspect scheduled jobs",
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
      handler: async (args) => {
        const action = needStr(args, "action");
        switch (action) {
          case "list":
            return jsonResult((await apiJson(api, "GET", "/jobs")).data);
          case "watches":
            return jsonResult((await apiJson(api, "GET", "/job-watches")).data);
          case "show": {
            const name = needStr(args, "name");
            return jsonResult(
              await apiObject(api, "GET", `/jobs/${encodePathSegment(name, "job name")}`),
            );
          }
          case "log": {
            const name = needStr(args, "name");
            const runId = str(args, "runId");
            const qs = runId ? `?run=${encodeURIComponent(runId)}` : "";
            const path = `/jobs/${encodePathSegment(name, "job name")}/log${qs}`;
            const response = await api.request("GET", path);
            if (response.status >= 400) {
              throw new Error(
                `GET ${path}: ${response.status} ${shortened(TEXT_DECODER.decode(response.body), 300)}`,
              );
            }
            const maxBytes = Math.max(
              1024,
              Math.min(int(args, "maxBytes") ?? DEFAULT_JOB_LOG_BYTES, 200_000),
            );
            const truncated = response.body.byteLength > maxBytes;
            const slice = truncated
              ? response.body.subarray(response.body.byteLength - maxBytes)
              : response.body;
            return jsonResult(
              wrapUntrustedData(
                "job_log",
                {
                  name,
                  ...(runId !== undefined && { runId }),
                  totalBytes: response.body.byteLength,
                  returnedBytes: slice.byteLength,
                  truncatedFromStart: truncated,
                  log: TEXT_DECODER.decode(slice),
                },
                { job: name },
              ),
            );
          }
          default:
            throw new Error(`Unknown jobs_read action: ${action}`);
        }
      },
    },
    {
      name: "jobs_manage",
      title: "Manage scheduled jobs",
      description:
        "Create/update a job spec, trigger a run now, stop a running job, delete a job, or watch/unwatch a job.",
      inputSchema: {
        type: "object",
        properties: {
          action: { type: "string", enum: ["upsert", "run", "stop", "delete", "watch", "unwatch"] },
          name: { type: "string" },
          spec: { type: "object", description: 'Job specification object (for action "upsert").' },
        },
        required: ["action", "name"],
        additionalProperties: false,
      },
      annotations: {
        title: "Manage scheduled jobs",
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: false,
        openWorldHint: true,
      },
      handler: async (args) => {
        const action = needStr(args, "action");
        const name = needStr(args, "name");
        const encoded = encodePathSegment(name, "job name");
        switch (action) {
          case "upsert": {
            const spec = obj(args, "spec");
            if (spec === undefined) {
              throw new Error("spec object is required for upsert");
            }
            return jsonResult(await apiObject(api, "PUT", `/jobs/${encoded}`, spec));
          }
          case "run":
            return jsonResult(await apiObject(api, "POST", `/jobs/${encoded}/run`, {}));
          case "stop":
            return jsonResult(await apiObject(api, "POST", `/jobs/${encoded}/stop`, {}));
          case "delete":
            return jsonResult(await apiObject(api, "DELETE", `/jobs/${encoded}`));
          case "watch":
            return jsonResult(await apiObject(api, "PUT", `/job-watches/${encoded}`, {}));
          case "unwatch":
            return jsonResult(await apiObject(api, "DELETE", `/job-watches/${encoded}`));
          default:
            throw new Error(`Unknown jobs_manage action: ${action}`);
        }
      },
    },
    {
      name: "workspace_settings_manage",
      title: "Manage workspace settings",
      description:
        "Update personal standing instructions, owner form details, default sandbox provider & trial, Chrome profiles, workspace default sharing, cost settings/projects/plan prices, or app telemetry.",
      inputSchema: {
        type: "object",
        properties: {
          action: {
            type: "string",
            enum: [
              "set_instructions",
              "update_details",
              "set_sandbox_provider",
              "set_sandbox_trial",
              "create_profile",
              "delete_profile",
              "set_workspace_sharing",
              "set_cost_settings",
              "set_cost_project",
              "set_plan_price",
              "set_app_events",
            ],
          },
          text: { type: "string", description: "Instructions text (empty string clears)." },
          details: {
            type: "object",
            description: "Partial owner details payload for PUT /details.",
          },
          provider: { type: "string", enum: ["cloudflare", "e2b", "sailbox"] },
          until: { description: "Trial end Unix ms timestamp, or null to disable." },
          profileName: { type: "string" },
          sharing: { type: "string", enum: ["private", "view", "prompt"] },
          costSettings: { type: "object" },
          source: { type: "string" },
          project: { type: ["string", "null"] },
          planId: { type: "string" },
          monthly: { type: ["number", "null"] },
          on: { type: "boolean" },
        },
        required: ["action"],
        additionalProperties: false,
      },
      annotations: {
        title: "Manage workspace settings",
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: true,
        openWorldHint: false,
      },
      handler: async (args) => {
        const action = needStr(args, "action");
        switch (action) {
          case "set_instructions": {
            const text = str(args, "text");
            if (text === undefined) {
              throw new Error("text is required (use empty string to clear)");
            }
            return jsonResult(await apiObject(api, "PUT", "/instructions", { text }));
          }
          case "update_details": {
            const details = obj(args, "details");
            if (details === undefined) {
              throw new Error("details object is required");
            }
            return jsonResult(await apiObject(api, "PUT", "/details", details));
          }
          case "set_sandbox_provider": {
            const provider = needStr(args, "provider");
            return jsonResult(await apiObject(api, "PUT", "/sandbox-provider", { provider }));
          }
          case "set_sandbox_trial": {
            if (!Object.hasOwn(args, "until")) {
              throw new Error("until (Unix ms or null) is required");
            }
            return jsonResult(
              await apiObject(api, "PUT", "/sandbox-provider/trial", { until: args["until"] }),
            );
          }
          case "create_profile": {
            const name = needStr(args, "profileName");
            return jsonResult(await apiObject(api, "POST", "/profiles", { name }));
          }
          case "delete_profile": {
            const name = needStr(args, "profileName");
            return jsonResult(
              await apiObject(api, "DELETE", `/profiles/${encodePathSegment(name, "profileName")}`),
            );
          }
          case "set_workspace_sharing": {
            const sharing = needStr(args, "sharing");
            return jsonResult(await apiObject(api, "PUT", "/workspace", { sharing }));
          }
          case "set_cost_settings": {
            const costSettings = obj(args, "costSettings");
            if (costSettings === undefined) {
              throw new Error("costSettings object is required");
            }
            return jsonResult(await apiObject(api, "PUT", "/cost-settings", costSettings));
          }
          case "set_cost_project": {
            const source = needStr(args, "source");
            const project = args["project"];
            if (project !== null && typeof project !== "string") {
              throw new Error("project must be a project id/name or null");
            }
            const resolved = project === null ? null : await resolveProjectId(api, project);
            return jsonResult(
              await apiObject(api, "PUT", "/cost-projects", { source, project: resolved }),
            );
          }
          case "set_plan_price": {
            const planId = needStr(args, "planId");
            if (!Object.hasOwn(args, "monthly")) {
              throw new Error("monthly (number or null) is required");
            }
            return jsonResult(
              await apiObject(api, "PUT", `/plan-prices/${encodePathSegment(planId, "planId")}`, {
                monthly: args["monthly"],
              }),
            );
          }
          case "set_app_events": {
            const on = bool(args, "on");
            if (on === undefined) {
              throw new Error("on (boolean) is required");
            }
            return jsonResult(await apiObject(api, "PUT", "/app-events", { on }));
          }
          default:
            throw new Error(`Unknown workspace_settings_manage action: ${action}`);
        }
      },
    },
    {
      name: "users_and_tokens_manage",
      title: "Manage users, runners, and tokens",
      description:
        "Manage workspace users (admin), revoke runners, and list/revoke/create API tokens. Token creation never returns raw ca_* values to the model: on local stdio it writes to a 0600 file; on remote /mcp it instructs running the CLI in a terminal.",
      inputSchema: {
        type: "object",
        properties: {
          action: {
            type: "string",
            enum: [
              "list_users",
              "upsert_user",
              "disable_user",
              "revoke_runner",
              "list_tokens",
              "create_token",
              "revoke_token",
            ],
          },
          owner: { type: "string" },
          displayName: { type: "string" },
          email: { type: "string" },
          slackUserId: { type: "string" },
          role: { type: "string", enum: ["admin", "member"] },
          runnerId: { type: "string" },
          tokenId: { type: "string" },
          label: { type: "string" },
        },
        required: ["action"],
        additionalProperties: false,
      },
      annotations: {
        title: "Manage users, runners, and tokens",
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: false,
        openWorldHint: false,
      },
      handler: async (args) => {
        const action = needStr(args, "action");
        switch (action) {
          case "list_users":
            return jsonResult((await apiJson(api, "GET", "/users")).data);
          case "upsert_user": {
            const owner = needStr(args, "owner");
            return jsonResult(
              await apiObject(api, "POST", "/users", {
                owner,
                ...(str(args, "displayName") !== undefined && {
                  displayName: str(args, "displayName"),
                }),
                ...(str(args, "email") !== undefined && { email: str(args, "email") }),
                ...(str(args, "slackUserId") !== undefined && {
                  slackUserId: str(args, "slackUserId"),
                }),
                ...(str(args, "role") !== undefined && { role: str(args, "role") }),
              }),
            );
          }
          case "disable_user": {
            const owner = needStr(args, "owner");
            return jsonResult(
              await apiObject(api, "DELETE", `/users/${encodePathSegment(owner, "owner")}`),
            );
          }
          case "revoke_runner": {
            const runnerId = needStr(args, "runnerId");
            return jsonResult(
              await apiObject(api, "DELETE", `/runners/${encodePathSegment(runnerId, "runnerId")}`),
            );
          }
          case "list_tokens": {
            const owner = str(args, "owner");
            const qs = owner ? `?owner=${encodeURIComponent(owner)}` : "";
            return jsonResult((await apiJson(api, "GET", `/tokens${qs}`)).data);
          }
          case "revoke_token": {
            const tokenId = needStr(args, "tokenId");
            return jsonResult(
              await apiObject(api, "DELETE", `/tokens/${encodePathSegment(tokenId, "tokenId")}`),
            );
          }
          case "create_token": {
            const owner = str(args, "owner");
            const label = str(args, "label") ?? "mcp";
            if (api.local === undefined) {
              return jsonResult({
                created: false,
                note: "Creating an API token over remote /mcp is withheld so raw ca_* tokens never enter model context. Run this command in a local terminal instead:",
                command: `cloud-agents tokens create${owner ? ` --owner ${owner}` : ""} --label ${JSON.stringify(label)}`,
              });
            }
            const created = await apiObject(api, "POST", "/tokens", {
              ...(owner !== undefined && { owner }),
              label,
            });
            const tokenId = String(created["id"] ?? "token");
            const rawToken = typeof created["token"] === "string" ? created["token"] : "";
            if (rawToken === "") {
              throw new Error("Worker did not return a token value");
            }
            const savedTo = await api.local.saveTokenToFile(tokenId, rawToken);
            const { token: _omitted, ...safeMeta } = created;
            return jsonResult({
              ...safeMeta,
              savedTo,
              note: "Raw token written directly to 0600 file and omitted from MCP output.",
            });
          }
          default:
            throw new Error(`Unknown users_and_tokens_manage action: ${action}`);
        }
      },
    },
  ];

  const resources: Array<McpResourceDefinition> = [
    {
      uri: "cloud-agents://status",
      name: "Deployment status",
      description: "Worker URL, authenticated owner, role, and live Worker/DO revisions.",
      mimeType: "application/json",
      read: async () => {
        const [whoami, revision] = await Promise.all([
          apiObject(api, "GET", "/whoami").catch((error: unknown) => ({
            error: formatError(error),
          })),
          apiObject(api, "GET", "/revision").catch((error: unknown) => ({
            error: formatError(error),
          })),
        ]);
        return {
          uri: "cloud-agents://status",
          mimeType: "application/json",
          text: JSON.stringify(
            {
              mode: api.isLocal ? "stdio" : "http",
              url: api.baseUrl() ?? null,
              whoami,
              revision,
            },
            null,
            2,
          ),
        };
      },
    },
    {
      uri: "cloud-agents://fleet",
      name: "Fleet tree",
      description: "Compact formatted tree of active cloud and runner agents.",
      mimeType: "text/plain",
      read: async () => {
        const rows = await apiArray(api, "GET", "/agents?shared=1");
        const tree = renderFleetTree(rows.map(toAgentRecord));
        return {
          uri: "cloud-agents://fleet",
          mimeType: "text/plain",
          text: tree || "(no active agents)",
        };
      },
    },
    {
      uri: "cloud-agents://approvals/pending",
      name: "Pending approvals",
      description: "Human-readable list of approval cards waiting on the owner.",
      mimeType: "application/json",
      read: async () => {
        const rows = await apiArray(api, "GET", "/approvals");
        return {
          uri: "cloud-agents://approvals/pending",
          mimeType: "application/json",
          text: JSON.stringify(rows.map(formatApprovalSummary), null, 2),
        };
      },
    },
    {
      uri: "cloud-agents://schema/sessions-sql",
      name: "sessions_sql schema",
      description: "SQLite tables and indexes available to the sessions_sql tool.",
      mimeType: "text/plain",
      read: async () => ({
        uri: "cloud-agents://schema/sessions-sql",
        mimeType: "text/plain",
        text: SESSIONS_SCHEMA,
      }),
    },
    {
      uri: "cloud-agents://docs/security",
      name: "Security trust boundaries",
      description: "Distilled trust boundaries and non-boundaries from SECURITY.md.",
      mimeType: "text/markdown",
      read: async () => ({
        uri: "cloud-agents://docs/security",
        mimeType: "text/markdown",
        text: SECURITY_DOC_SUMMARY,
      }),
    },
  ];

  const resourceTemplates: Array<McpResourceTemplateDefinition> = [
    {
      uriTemplate: "cloud-agents://agent/{id}/status",
      name: "Agent status",
      description: "Live status, sandbox state, pending asks/approvals, and usage for one agent.",
      mimeType: "application/json",
      match: matchAgentResource("status"),
      read: async ({ id = "" }) => {
        const encoded = encodePathSegment(id, "agentId");
        const [status, usage] = await Promise.all([
          apiObject(api, "GET", `/agents/${encoded}`),
          apiJson(api, "GET", `/agents/${encoded}/usage`).then((r) => r.data),
        ]);
        return {
          uri: `cloud-agents://agent/${id}/status`,
          mimeType: "application/json",
          text: JSON.stringify({ agentId: id, status, usage }, null, 2),
        };
      },
    },
    {
      uriTemplate: "cloud-agents://agent/{id}/diff",
      name: "Agent workspace diff",
      description: "Workspace diff (never wakes the sandbox) with untrusted-data framing.",
      mimeType: "text/plain",
      match: matchAgentResource("diff"),
      read: async ({ id = "" }) => {
        const raw = await apiObject(
          api,
          "GET",
          `/agents/${encodePathSegment(id, "agentId")}/changes`,
        );
        const summary = summarizeChanges(raw, DEFAULT_DIFF_CHARS);
        return {
          uri: `cloud-agents://agent/${id}/diff`,
          mimeType: "text/plain",
          text: frameUntrustedText("diff", JSON.stringify(summary, null, 2), `agent=${id}`),
        };
      },
    },
    {
      uriTemplate: "cloud-agents://agent/{id}/transcript",
      name: "Agent transcript",
      description: "Bounded recent transcript entries with untrusted-data framing.",
      mimeType: "text/plain",
      match: matchAgentResource("transcript"),
      read: async ({ id = "" }) => {
        const { data } = await apiJson(
          api,
          "GET",
          `/agents/${encodePathSegment(id, "agentId")}/transcript`,
        );
        const summary = summarizeTranscript(data, DEFAULT_TRANSCRIPT_TAIL);
        return {
          uri: `cloud-agents://agent/${id}/transcript`,
          mimeType: "text/plain",
          text: frameUntrustedText("transcript", JSON.stringify(summary, null, 2), `agent=${id}`),
        };
      },
    },
  ];

  const prompts = createPrompts(api.isLocal);

  return { tools, resources, resourceTemplates, prompts };
}

function buildSecretUse(args: JsonObject): JsonObject | undefined {
  const kind = str(args, "kind");
  if (kind === undefined) {
    return undefined;
  }
  if (kind === "env") {
    return { kind: "env" };
  }
  if (kind === "proxy") {
    const hosts = strArray(args, "hosts");
    if (hosts === undefined || hosts.length === 0) {
      throw new Error("hosts is required for proxy secrets");
    }
    const basicUser = str(args, "basicUser");
    const header = str(args, "header");
    return {
      kind: "proxy",
      hosts,
      ...(basicUser !== undefined
        ? { basicUser }
        : { header: header ?? "Authorization: Bearer {secret}" }),
    };
  }
  if (kind === "typed") {
    const approve = bool(args, "approve");
    return {
      kind: "typed",
      form: "text",
      ...(approve !== undefined && { approve }),
    };
  }
  if (kind === "card") {
    const approve = bool(args, "approve") ?? true;
    const billing = str(args, "billing");
    return {
      kind: "typed",
      form: "card",
      approve,
      ...(billing !== undefined && { billing }),
    };
  }
  throw new Error(`Unknown secret kind: ${kind}`);
}
