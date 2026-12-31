import type { JsonObject } from "@earendil-works/pi-durable";
import { formatError, isJsonObject } from "../parse.ts";
import { redactText } from "./redaction.ts";

export const SUPPORTED_PROTOCOL_VERSIONS = ["2025-06-18", "2024-11-05"] as const;
export const DEFAULT_PROTOCOL_VERSION = "2025-06-18";

export type McpToolAnnotations = {
  title?: string;
  readOnlyHint?: boolean;
  destructiveHint?: boolean;
  idempotentHint?: boolean;
  openWorldHint?: boolean;
};

export type McpContentBlock =
  | { type: "text"; text: string }
  | { type: "image"; data: string; mimeType: string };

export type McpToolResult = {
  content: Array<McpContentBlock>;
  isError?: boolean;
};

export type McpCallContext = {
  sendProgress?: (progress: number, total?: number, message?: string) => Promise<void>;
  signal?: AbortSignal;
  noApprovals?: boolean;
};

export type McpToolDefinition = {
  name: string;
  title?: string;
  description: string;
  inputSchema: JsonObject;
  annotations: McpToolAnnotations;
  /** Marks approval-deciding tools so --no-approvals can hide them when requested. */
  isApprovalDecision?: boolean;
  handler: (args: JsonObject, ctx: McpCallContext) => Promise<McpToolResult>;
};

export type McpResourceContent = {
  uri: string;
  mimeType: string;
  text: string;
};

export type McpResourceDefinition = {
  uri: string;
  name: string;
  description: string;
  mimeType: string;
  read: () => Promise<McpResourceContent>;
};

export type McpResourceTemplateDefinition = {
  uriTemplate: string;
  name: string;
  description: string;
  mimeType: string;
  match: (uri: string) => Record<string, string> | undefined;
  read: (params: Record<string, string>) => Promise<McpResourceContent>;
};

export type McpPromptArgument = {
  name: string;
  description: string;
  required?: boolean;
};

export type McpPromptMessage = {
  role: "user" | "assistant";
  content: { type: "text"; text: string };
};

export type McpPromptResult = {
  description: string;
  messages: Array<McpPromptMessage>;
};

export type McpPromptDefinition = {
  name: string;
  description: string;
  arguments?: Array<McpPromptArgument>;
  get: (args: Record<string, string>) => Promise<McpPromptResult>;
};

export type JsonRpcId = string | number | null;

export type JsonRpcResponse =
  | { jsonrpc: "2.0"; id: JsonRpcId; result: unknown }
  | { jsonrpc: "2.0"; id: JsonRpcId; error: { code: number; message: string; data?: unknown } };

export type McpServerOptions = {
  name?: string;
  version?: string;
  instructions?: string;
  tools: ReadonlyArray<McpToolDefinition>;
  resources: ReadonlyArray<McpResourceDefinition>;
  resourceTemplates?: ReadonlyArray<McpResourceTemplateDefinition>;
  prompts: ReadonlyArray<McpPromptDefinition>;
  readOnly?: boolean;
  noApprovals?: boolean;
  extraSecrets?: () => ReadonlyArray<string>;
};

const PARSE_ERROR = -32_700;
const INVALID_REQUEST = -32_600;
const METHOD_NOT_FOUND = -32_601;
const INVALID_PARAMS = -32_602;
const INTERNAL_ERROR = -32_603;
const RESOURCE_NOT_FOUND = -32_002;

export function jsonResult(value: unknown, isError?: boolean): McpToolResult {
  const result: McpToolResult = {
    content: [{ type: "text", text: JSON.stringify(value, null, 2) }],
  };
  if (isError === true) {
    result.isError = true;
  }
  return result;
}

export function textResult(text: string, isError?: boolean): McpToolResult {
  const result: McpToolResult = {
    content: [{ type: "text", text }],
  };
  if (isError === true) {
    result.isError = true;
  }
  return result;
}

export function imageResult(data: string, mimeType: string, caption?: string): McpToolResult {
  const content: Array<McpContentBlock> = [];
  if (caption !== undefined && caption !== "") {
    content.push({ type: "text", text: caption });
  }
  content.push({ type: "image", data, mimeType });
  return { content };
}

function isRpcId(value: unknown): value is JsonRpcId {
  return value === null || typeof value === "string" || typeof value === "number";
}

function errorResponse(
  id: JsonRpcId,
  code: number,
  message: string,
  extraSecrets?: ReadonlyArray<string>,
): JsonRpcResponse {
  return {
    jsonrpc: "2.0",
    id,
    error: { code, message: redactText(message, extraSecrets) },
  };
}

export function isValidRasterImage(bytes: Uint8Array, mimeType: string): boolean {
  const mime = (mimeType.split(";")[0] ?? "").trim().toLowerCase();
  if (mime === "image/png") {
    return (
      bytes.length >= 8 &&
      bytes[0] === 0x89 &&
      bytes[1] === 0x50 &&
      bytes[2] === 0x4e &&
      bytes[3] === 0x47 &&
      bytes[4] === 0x0d &&
      bytes[5] === 0x0a &&
      bytes[6] === 0x1a &&
      bytes[7] === 0x0a
    );
  }
  if (mime === "image/jpeg" || mime === "image/jpg") {
    return bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
  }
  if (mime === "image/gif") {
    return (
      bytes.length >= 6 &&
      bytes[0] === 0x47 &&
      bytes[1] === 0x49 &&
      bytes[2] === 0x46 &&
      bytes[3] === 0x38 &&
      (bytes[4] === 0x37 || bytes[4] === 0x39) &&
      bytes[5] === 0x61
    );
  }
  if (mime === "image/webp") {
    return (
      bytes.length >= 12 &&
      bytes[0] === 0x52 &&
      bytes[1] === 0x49 &&
      bytes[2] === 0x46 &&
      bytes[3] === 0x46 &&
      bytes[8] === 0x57 &&
      bytes[9] === 0x45 &&
      bytes[10] === 0x42 &&
      bytes[11] === 0x50
    );
  }
  return false;
}

function decodeBase64Bytes(b64: string): Uint8Array {
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function scrubBase64Payloads(text: string, extraSecrets?: ReadonlyArray<string>): string {
  if (!text.includes('"base64"')) {
    return text;
  }
  const decoder = new TextDecoder();
  return text.replaceAll(/"base64"\s*:\s*"([A-Za-z0-9+/=]{16,})"/g, (match, b64: string) => {
    try {
      const decoded = decoder.decode(decodeBase64Bytes(b64));
      if (redactText(decoded, extraSecrets) !== decoded) {
        return '"base64": "[REDACTED: binary payload contains secret material]"';
      }
    } catch {
      return match;
    }
    return match;
  });
}

function scrubImageBlock(
  block: { type: "image"; data: string; mimeType: string },
  extraSecrets?: ReadonlyArray<string>,
): McpContentBlock {
  try {
    const bytes = decodeBase64Bytes(block.data);
    if (!isValidRasterImage(bytes, block.mimeType)) {
      return {
        type: "text",
        text: "[REDACTED: image payload rejected (invalid raster signature)]",
      };
    }
    const decoded = new TextDecoder().decode(bytes);
    if (redactText(decoded, extraSecrets) !== decoded) {
      return { type: "text", text: "[REDACTED: image payload contains secret material]" };
    }
    return block;
  } catch {
    return { type: "text", text: "[REDACTED: image payload rejected (invalid base64)]" };
  }
}

function scrubToolResult(
  result: McpToolResult,
  extraSecrets?: ReadonlyArray<string>,
): McpToolResult {
  return {
    ...(result.isError === true && { isError: true }),
    content: result.content.map((block) =>
      block.type === "text"
        ? {
            type: "text",
            text: redactText(scrubBase64Payloads(block.text, extraSecrets), extraSecrets),
          }
        : scrubImageBlock(block, extraSecrets),
    ),
  };
}

/** Zero-dependency plain-TypeScript MCP JSON-RPC 2.0 server shared by local stdio and Worker HTTP transports. */
export class McpServer {
  private readonly name: string;
  private readonly version: string;
  private readonly instructions: string | undefined;
  private readonly tools: ReadonlyArray<McpToolDefinition>;
  private readonly toolMap: ReadonlyMap<string, McpToolDefinition>;
  private readonly resources: ReadonlyArray<McpResourceDefinition>;
  private readonly resourceMap: ReadonlyMap<string, McpResourceDefinition>;
  private readonly resourceTemplates: ReadonlyArray<McpResourceTemplateDefinition>;
  private readonly prompts: ReadonlyArray<McpPromptDefinition>;
  private readonly promptMap: ReadonlyMap<string, McpPromptDefinition>;
  private readonly noApprovals: boolean;
  private readonly extraSecrets: () => ReadonlyArray<string>;

  constructor(options: McpServerOptions) {
    this.name = options.name ?? "cloud-agents";
    this.version = options.version ?? "0.1.0";
    this.instructions = options.instructions;
    this.noApprovals = options.noApprovals === true;
    this.tools = options.tools.filter((tool) => {
      if (options.readOnly === true && tool.annotations.readOnlyHint !== true) {
        return false;
      }
      if (options.noApprovals === true && tool.isApprovalDecision === true) {
        return false;
      }
      return true;
    });
    this.toolMap = new Map(this.tools.map((tool) => [tool.name, tool]));
    this.resources = options.resources;
    this.resourceMap = new Map(options.resources.map((resource) => [resource.uri, resource]));
    this.resourceTemplates = options.resourceTemplates ?? [];
    this.prompts = options.prompts;
    this.promptMap = new Map(options.prompts.map((prompt) => [prompt.name, prompt]));
    this.extraSecrets = options.extraSecrets ?? (() => []);
  }

  /** Parses and dispatches a single JSON-RPC message or batch. Returns undefined when only notifications were received. */
  async handlePayload(
    raw: unknown,
    notify?: (notification: JsonObject) => Promise<void>,
  ): Promise<JsonRpcResponse | Array<JsonRpcResponse> | undefined> {
    if (Array.isArray(raw)) {
      if (raw.length === 0) {
        return errorResponse(null, INVALID_REQUEST, "Empty JSON-RPC batch", this.extraSecrets());
      }
      const answers = await Promise.all(raw.map((entry) => this.handleMessage(entry, notify)));
      const replies = answers.filter((entry): entry is JsonRpcResponse => entry !== undefined);
      return replies.length === 0 ? undefined : replies;
    }
    return this.handleMessage(raw, notify);
  }

  /** Parses a raw UTF-8 JSON string and handles it, returning a parse-error response on invalid JSON. */
  async handleJsonText(
    text: string,
    notify?: (notification: JsonObject) => Promise<void>,
  ): Promise<JsonRpcResponse | Array<JsonRpcResponse> | undefined> {
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      return errorResponse(null, PARSE_ERROR, "Parse error: invalid JSON", this.extraSecrets());
    }
    return this.handlePayload(parsed, notify);
  }

  private async handleMessage(
    message: unknown,
    notify?: (notification: JsonObject) => Promise<void>,
  ): Promise<JsonRpcResponse | undefined> {
    const secrets = this.extraSecrets();
    if (!isJsonObject(message)) {
      return errorResponse(null, INVALID_REQUEST, "Invalid Request: expected JSON object", secrets);
    }
    if (message["jsonrpc"] !== "2.0" || typeof message["method"] !== "string") {
      const id = isRpcId(message["id"]) ? message["id"] : null;
      return errorResponse(id, INVALID_REQUEST, "Invalid Request", secrets);
    }
    const hasId = Object.hasOwn(message, "id");
    const id = hasId && isRpcId(message["id"]) ? message["id"] : null;
    if (hasId && !isRpcId(message["id"])) {
      return errorResponse(
        null,
        INVALID_REQUEST,
        "Invalid Request: id must be string, number or null",
        secrets,
      );
    }
    const method = message["method"];
    const params = isJsonObject(message["params"]) ? message["params"] : {};

    if (!hasId) {
      return undefined;
    }

    try {
      switch (method) {
        case "initialize": {
          const requested =
            typeof params["protocolVersion"] === "string" ? params["protocolVersion"] : undefined;
          const protocolVersion =
            requested !== undefined &&
            (SUPPORTED_PROTOCOL_VERSIONS as ReadonlyArray<string>).includes(requested)
              ? requested
              : DEFAULT_PROTOCOL_VERSION;
          return {
            jsonrpc: "2.0",
            id,
            result: {
              protocolVersion,
              capabilities: {
                tools: { listChanged: false },
                resources: { subscribe: false, listChanged: false },
                prompts: { listChanged: false },
              },
              serverInfo: {
                name: this.name,
                version: this.version,
              },
              ...(this.instructions !== undefined && { instructions: this.instructions }),
            },
          };
        }
        case "ping": {
          return { jsonrpc: "2.0", id, result: {} };
        }
        case "tools/list": {
          return {
            jsonrpc: "2.0",
            id,
            result: {
              tools: this.tools.map((tool) => ({
                name: tool.name,
                ...(tool.title !== undefined && { title: tool.title }),
                description: tool.description,
                inputSchema: tool.inputSchema,
                annotations: tool.annotations,
              })),
            },
          };
        }
        case "tools/call": {
          const name = params["name"];
          if (typeof name !== "string" || name === "") {
            return errorResponse(id, INVALID_PARAMS, "tools/call requires a tool name", secrets);
          }
          const tool = this.toolMap.get(name);
          if (tool === undefined) {
            return errorResponse(id, INVALID_PARAMS, `Unknown tool: ${name}`, secrets);
          }
          const rawArgs = params["arguments"];
          if (rawArgs !== undefined && !isJsonObject(rawArgs)) {
            return errorResponse(
              id,
              INVALID_PARAMS,
              "Tool arguments must be a JSON object",
              secrets,
            );
          }
          const meta = isJsonObject(params["_meta"]) ? params["_meta"] : undefined;
          const progressToken = meta?.["progressToken"];
          const sendProgress =
            notify !== undefined &&
            (typeof progressToken === "string" || typeof progressToken === "number")
              ? async (progress: number, total?: number, progressMessage?: string) => {
                  await notify({
                    jsonrpc: "2.0",
                    method: "notifications/progress",
                    params: {
                      progressToken,
                      progress,
                      ...(total !== undefined && { total }),
                      ...(progressMessage !== undefined && {
                        message: redactText(progressMessage, this.extraSecrets()),
                      }),
                    },
                  });
                }
              : undefined;
          try {
            const result = await tool.handler(rawArgs ?? {}, {
              sendProgress,
              noApprovals: this.noApprovals,
            });
            return {
              jsonrpc: "2.0",
              id,
              result: scrubToolResult(result, this.extraSecrets()),
            };
          } catch (error: unknown) {
            return {
              jsonrpc: "2.0",
              id,
              result: scrubToolResult(textResult(formatError(error), true), this.extraSecrets()),
            };
          }
        }
        case "resources/list": {
          return {
            jsonrpc: "2.0",
            id,
            result: {
              resources: this.resources.map(({ uri, name, description, mimeType }) => ({
                uri,
                name,
                description,
                mimeType,
              })),
            },
          };
        }
        case "resources/templates/list": {
          return {
            jsonrpc: "2.0",
            id,
            result: {
              resourceTemplates: this.resourceTemplates.map(
                ({ uriTemplate, name, description, mimeType }) => ({
                  uriTemplate,
                  name,
                  description,
                  mimeType,
                }),
              ),
            },
          };
        }
        case "resources/read": {
          const uri = params["uri"];
          if (typeof uri !== "string" || uri === "") {
            return errorResponse(id, INVALID_PARAMS, "resources/read requires a uri", secrets);
          }
          const direct = this.resourceMap.get(uri);
          if (direct !== undefined) {
            const content = await direct.read();
            return {
              jsonrpc: "2.0",
              id,
              result: {
                contents: [
                  {
                    uri: content.uri,
                    mimeType: content.mimeType,
                    text: redactText(content.text, this.extraSecrets()),
                  },
                ],
              },
            };
          }
          for (const template of this.resourceTemplates) {
            const matched = template.match(uri);
            if (matched !== undefined) {
              const content = await template.read(matched);
              return {
                jsonrpc: "2.0",
                id,
                result: {
                  contents: [
                    {
                      uri: content.uri,
                      mimeType: content.mimeType,
                      text: redactText(content.text, this.extraSecrets()),
                    },
                  ],
                },
              };
            }
          }
          return errorResponse(id, RESOURCE_NOT_FOUND, `Unknown resource: ${uri}`, secrets);
        }
        case "prompts/list": {
          return {
            jsonrpc: "2.0",
            id,
            result: {
              prompts: this.prompts.map((prompt) => ({
                name: prompt.name,
                description: prompt.description,
                ...(prompt.arguments !== undefined && { arguments: prompt.arguments }),
              })),
            },
          };
        }
        case "prompts/get": {
          const name = params["name"];
          if (typeof name !== "string" || name === "") {
            return errorResponse(id, INVALID_PARAMS, "prompts/get requires a prompt name", secrets);
          }
          const prompt = this.promptMap.get(name);
          if (prompt === undefined) {
            return errorResponse(id, INVALID_PARAMS, `Unknown prompt: ${name}`, secrets);
          }
          const rawPromptArgs = isJsonObject(params["arguments"]) ? params["arguments"] : {};
          const promptArgs: Record<string, string> = {};
          for (const [key, value] of Object.entries(rawPromptArgs)) {
            if (typeof value === "string") {
              promptArgs[key] = value;
            }
          }
          for (const arg of prompt.arguments ?? []) {
            if (
              arg.required === true &&
              (promptArgs[arg.name] === undefined || promptArgs[arg.name] === "")
            ) {
              return errorResponse(
                id,
                INVALID_PARAMS,
                `Prompt "${name}" requires argument "${arg.name}"`,
                secrets,
              );
            }
          }
          const promptResult = await prompt.get(promptArgs);
          const freshSecrets = this.extraSecrets();
          return {
            jsonrpc: "2.0",
            id,
            result: {
              description: redactText(promptResult.description, freshSecrets),
              messages: promptResult.messages.map((msg) => ({
                role: msg.role,
                content: { type: "text", text: redactText(msg.content.text, freshSecrets) },
              })),
            },
          };
        }
        default:
          return errorResponse(id, METHOD_NOT_FOUND, `Method not found: ${method}`, secrets);
      }
    } catch (error: unknown) {
      return errorResponse(id, INTERNAL_ERROR, formatError(error), this.extraSecrets());
    }
  }
}
