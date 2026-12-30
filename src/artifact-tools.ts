import type {
  Extension,
  JsonObject,
  ToolExecutionApi,
  ToolExecutionResult,
  ToolRegistration,
} from "@earendil-works/pi-durable";
import type {
  ClaudeArtifactCall,
  ClaudeArtifactDbOp,
  ClaudeArtifactDbWrite,
  ClaudeArtifactPublishFile,
  ClaudeArtifactResult,
  ClaudeArtifactScope,
} from "./claude-artifacts.ts";
import { isJsonObject } from "./parse.ts";
import type {
  RadiusArtifactCall,
  RadiusArtifactFileInput,
  RadiusArtifactResult,
  RadiusArtifactView,
  RadiusVisibility,
} from "./radius-artifacts.ts";

// agent-default (not a user rule): 2026-12-30 — matches read_file_ref inline text cap.
const MAX_INLINE_CHARS = 32_000;

export type ArtifactToolHost = {
  claudeArtifact: (call: ClaudeArtifactCall) => Promise<ClaudeArtifactResult>;
  radiusArtifact: (call: RadiusArtifactCall) => Promise<RadiusArtifactResult>;
  readFile: (
    path: string,
    context: Parameters<ToolRegistration["execute"]>[2],
    api: ToolExecutionApi,
  ) => Promise<{ bytes: Uint8Array; name: string } | { error: string }>;
  writeFile: (
    path: string,
    bytes: Uint8Array,
    context: Parameters<ToolRegistration["execute"]>[2],
  ) => Promise<string | undefined>;
};

function err(text: string): ToolExecutionResult {
  return { output: [{ type: "text", text }], isError: true };
}

function ok(text: string): ToolExecutionResult {
  return { output: [{ type: "text", text }] };
}

function str(args: JsonObject, key: string): string | undefined {
  const value = args[key];
  if (typeof value !== "string") {
    return undefined;
  }
  const trimmed = value.trim();
  return trimmed === "" ? undefined : trimmed;
}

function rawStr(args: JsonObject, key: string): string | undefined {
  const value = args[key];
  return typeof value === "string" ? value : undefined;
}

function num(args: JsonObject, key: string): number | undefined {
  const value = args[key];
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function bool(args: JsonObject, key: string): boolean | undefined {
  const value = args[key];
  return typeof value === "boolean" ? value : undefined;
}

function strArray(args: JsonObject, key: string): Array<string> | undefined {
  const value = args[key];
  if (!Array.isArray(value)) {
    return undefined;
  }
  return value.filter((item): item is string => typeof item === "string" && item.trim() !== "");
}

function parseDbOp(value: string | undefined): ClaudeArtifactDbOp | undefined {
  switch (value) {
    case "list":
    case "get":
    case "query":
    case "set":
    case "update":
    case "delete":
    case "batch":
      return value;
    default:
      return undefined;
  }
}

async function formatDownloadResult(
  label: string,
  meta: JsonObject,
  file: { path: string; contentType: string; bytes: Uint8Array } | undefined,
  saveTo: string | undefined,
  host: ArtifactToolHost,
  context: Parameters<ToolRegistration["execute"]>[2],
): Promise<ToolExecutionResult> {
  const header = JSON.stringify(meta, null, 2);
  if (file === undefined) {
    return ok(header);
  }
  if (saveTo !== undefined) {
    const problem = await host.writeFile(saveTo, file.bytes, context);
    if (problem !== undefined) {
      return err(problem);
    }
    return ok(
      `${header}\n\nSaved ${label} file "${file.path}" (${file.contentType}, ${file.bytes.byteLength} bytes) to ${saveTo}.`,
    );
  }
  const decoded = new TextDecoder().decode(file.bytes);
  const preview =
    decoded.length > MAX_INLINE_CHARS
      ? `${decoded.slice(0, MAX_INLINE_CHARS)}\n… (truncated; ${file.bytes.byteLength} bytes in all; pass saveTo to save the full file locally)`
      : decoded;
  return ok(
    `${header}\n\n--- ${file.path} (${file.contentType}, ${file.bytes.byteLength} bytes) ---\n${preview}`,
  );
}

/** Deferred tools for native Claude artifacts (pages, shared ArtifactData databases, and comments). */
export function claudeArtifactsExtension(host: ArtifactToolHost): Extension {
  const artifactTool: ToolRegistration = {
    name: "claude_artifact",
    description:
      "Use and manage hosted Claude artifacts (claude.ai/artifact/...) directly through your owner's Claude OAuth sign-in, without a browser or Mac runner. Actions: 'list' (scope: mine/shared/all, optional search/limit/page_token), 'read' (metadata, capabilities, and HTML or specific file path; pass saveTo to save locally), 'list_files' (files and versions), 'publish' (create a new artifact or update an existing url in place from inline content, a local file_path, and/or multi-file files map; supports capabilities, contract, title, description, icon, label, base_version, force, pin), 'pin' / 'unpin' (sidebar pin), 'delete' (permanently removes the artifact), and 'contract' (fetches the live runtime capability guidance or capability .d.ts definitions).",
    deferred: true,
    replay: "unsafe",
    parameters: {
      type: "object",
      required: ["action"],
      properties: {
        action: {
          type: "string",
          enum: ["list", "read", "list_files", "publish", "pin", "unpin", "delete", "contract"],
          description: "Artifact operation to perform.",
        },
        url: {
          type: "string",
          description:
            "Claude artifact URL (https://claude.ai/artifact/... or /code/artifact/<uuid>) or id. Required for read, list_files, pin, unpin, delete, and in-place publish updates.",
        },
        scope: {
          type: "string",
          enum: ["mine", "shared", "all"],
          description:
            "list only: which artifacts to enumerate (default: mine, or all with search).",
        },
        search: { type: "string", description: "list only: search query." },
        limit: { type: "number", description: "list only: max rows (1-100, default 25)." },
        page_token: {
          type: "string",
          description: "list only: pagination cursor from a prior list.",
        },
        path: {
          type: "string",
          description:
            "read only: specific file path inside a multi-file artifact (default: index.html).",
        },
        saveTo: {
          type: "string",
          description: "read only: optional workspace path to save the downloaded file bytes to.",
        },
        content: {
          type: "string",
          description: "publish only: inline HTML or Markdown content for index.html.",
        },
        file_path: {
          type: "string",
          description: "publish only: local workspace file path to publish as index.html.",
        },
        files: {
          type: "object",
          description:
            "publish only: map of published relative path -> inline string, { content, contentType? }, or { path } (local workspace file) for multi-file artifacts.",
          additionalProperties: true,
        },
        title: {
          type: "string",
          description: "publish only: short title shown in browser tab and gallery.",
        },
        description: {
          type: "string",
          description: "publish only: one-sentence gallery subtitle.",
        },
        icon: { type: "string", description: "publish only: short icon name or emoji." },
        label: { type: "string", description: "publish only: short version label." },
        capabilities: {
          type: "object",
          description:
            "publish only: runtime capabilities map (e.g. { db: {} }). Call action 'contract' first to read the live runtime contract.",
          additionalProperties: true,
        },
        contract: {
          type: "string",
          description: "publish or contract: runtime contract version (e.g. 'latest' or '0.2.99').",
        },
        capability: {
          type: "string",
          description:
            "contract only: capability name (e.g. 'db') to fetch its TypeScript definitions.",
        },
        base_version: {
          type: "number",
          description:
            "publish update only: expected live version number; publish is refused if a newer version exists unless force is true.",
        },
        force: {
          type: "boolean",
          description: "publish update only: overwrite even if the live version changed.",
        },
        pin: {
          type: "boolean",
          description: "publish only: pin the published artifact in the claude.ai sidebar.",
        },
      },
    },
    async execute(rawArgs, api, context) {
      const args = isJsonObject(rawArgs) ? rawArgs : {};
      const action = str(args, "action");
      if (action === undefined) {
        return err("action is required.");
      }

      if (action === "list") {
        const rawScope = str(args, "scope");
        const scope: ClaudeArtifactScope | undefined =
          rawScope === "mine" || rawScope === "shared" || rawScope === "all" ? rawScope : undefined;
        const result = await host.claudeArtifact({
          action: "list",
          ...(scope !== undefined && { scope }),
          ...(str(args, "search") !== undefined && { search: str(args, "search") }),
          ...(num(args, "limit") !== undefined && { limit: num(args, "limit") }),
          ...(str(args, "page_token") !== undefined && { pageToken: str(args, "page_token") }),
        });
        return result.ok ? ok(JSON.stringify(result.data, null, 2)) : err(result.error);
      }

      if (action === "contract") {
        const result = await host.claudeArtifact({
          action: "contract",
          ...(str(args, "contract") !== undefined && { version: str(args, "contract") }),
          ...(str(args, "capability") !== undefined && { capability: str(args, "capability") }),
        });
        if (!result.ok) {
          return err(result.error);
        }
        const text =
          typeof result.data["definitions"] === "string"
            ? result.data["definitions"]
            : typeof result.data["prompt"] === "string"
              ? `Contract ${String(result.data["version"] ?? "")} (capabilities: ${JSON.stringify(result.data["capabilities"] ?? [])})\n\n${result.data["prompt"]}`
              : JSON.stringify(result.data, null, 2);
        return ok(text);
      }

      if (action === "read") {
        const url = str(args, "url");
        if (url === undefined) {
          return err("url is required for action 'read'.");
        }
        const result = await host.claudeArtifact({
          action: "read",
          url,
          ...(str(args, "path") !== undefined && { path: str(args, "path") }),
        });
        if (!result.ok) {
          return err(result.error);
        }
        return formatDownloadResult(
          "Claude artifact",
          result.data,
          result.file,
          str(args, "saveTo"),
          host,
          context,
        );
      }

      if (
        action === "list_files" ||
        action === "pin" ||
        action === "unpin" ||
        action === "delete"
      ) {
        const url = str(args, "url");
        if (url === undefined) {
          return err(`url is required for action '${action}'.`);
        }
        const result = await host.claudeArtifact({ action, url });
        return result.ok ? ok(JSON.stringify(result.data, null, 2)) : err(result.error);
      }

      if (action === "publish") {
        let content = rawStr(args, "content");
        const filePath = str(args, "file_path");
        if (content !== undefined && filePath !== undefined) {
          return err("Provide either content or file_path, not both.");
        }
        if (filePath !== undefined) {
          const read = await host.readFile(filePath, context, api);
          if ("error" in read) {
            return err(read.error);
          }
          content = new TextDecoder().decode(read.bytes);
        }

        const files: Array<ClaudeArtifactPublishFile> = [];
        const rawFiles = args["files"];
        if (rawFiles !== undefined) {
          if (!isJsonObject(rawFiles)) {
            return err("files must be an object mapping published paths to content or { path }.");
          }
          for (const [pubPath, entry] of Object.entries(rawFiles)) {
            if (typeof entry === "string") {
              files.push({ path: pubPath, content: entry });
              continue;
            }
            if (!isJsonObject(entry)) {
              return err(`Invalid entry for files["${pubPath}"].`);
            }
            const inline = rawStr(entry, "content");
            const localPath = str(entry, "path");
            const contentType = str(entry, "contentType") ?? str(entry, "content_type");
            if (inline !== undefined && localPath !== undefined) {
              return err(`files["${pubPath}"]: provide either content or path, not both.`);
            }
            if (localPath !== undefined) {
              const read = await host.readFile(localPath, context, api);
              if ("error" in read) {
                return err(read.error);
              }
              files.push({
                path: pubPath,
                content: new TextDecoder().decode(read.bytes),
                ...(contentType !== undefined && { contentType }),
              });
            } else if (inline !== undefined) {
              files.push({
                path: pubPath,
                content: inline,
                ...(contentType !== undefined && { contentType }),
              });
            } else {
              return err(`files["${pubPath}"] must have content or path.`);
            }
          }
        }

        const baseVersion = num(args, "base_version") ?? str(args, "base_version");
        const capabilities = isJsonObject(args["capabilities"]) ? args["capabilities"] : undefined;
        const result = await host.claudeArtifact({
          action: "publish",
          ...(str(args, "url") !== undefined && { url: str(args, "url") }),
          ...(content !== undefined && { content }),
          ...(files.length > 0 && { files }),
          ...(str(args, "title") !== undefined && { title: str(args, "title") }),
          ...(str(args, "description") !== undefined && { description: str(args, "description") }),
          ...(str(args, "icon") !== undefined && { icon: str(args, "icon") }),
          ...(str(args, "label") !== undefined && { label: str(args, "label") }),
          ...(capabilities !== undefined && { capabilities }),
          ...(str(args, "contract") !== undefined && { contract: str(args, "contract") }),
          ...(baseVersion !== undefined && { baseVersion }),
          ...(bool(args, "force") !== undefined && { force: bool(args, "force") }),
          ...(bool(args, "pin") !== undefined && { pin: bool(args, "pin") }),
        });
        return result.ok ? ok(JSON.stringify(result.data, null, 2)) : err(result.error);
      }

      return err(`Unknown claude_artifact action "${action}".`);
    },
  };

  const dataTool: ToolRegistration = {
    name: "claude_artifact_data",
    description:
      "Read and write a Claude artifact's shared ArtifactData (window.claude.use('db')) database directly through your owner's Claude OAuth sign-in. Supports op: 'list', 'get', 'query', 'set', 'update', 'delete', and 'batch'. Use if_version from a fresh read when updating shared records.",
    deferred: true,
    replay: "unsafe",
    parameters: {
      type: "object",
      required: ["url", "op"],
      properties: {
        url: {
          type: "string",
          description: "Claude artifact URL (https://claude.ai/artifact/...) or id.",
        },
        op: {
          type: "string",
          enum: ["list", "get", "query", "set", "update", "delete", "batch"],
          description: "Database operation to run.",
        },
        collection: {
          type: "string",
          description: "Collection name (required for list, get, query, set, update, delete).",
        },
        doc_id: {
          type: "string",
          description: "Document id (required for get, set, update, delete).",
        },
        data: {
          type: "object",
          description: "Document fields for set or update.",
          additionalProperties: true,
        },
        replace: {
          type: "boolean",
          description: "set only: true replaces the full document (default true).",
        },
        if_version: {
          type: "number",
          description: "Optional optimistic concurrency version from a fresh read.",
        },
        query: {
          type: "object",
          description: "list or query options (e.g. where, orderBy, limit, cursor).",
          additionalProperties: true,
        },
        writes: {
          type: "array",
          description:
            "batch only: list of { op: 'set'|'update'|'delete', collection, doc_id, data?, replace?, ifVersion? }.",
          items: { type: "object", additionalProperties: true },
        },
      },
    },
    async execute(rawArgs) {
      const args = isJsonObject(rawArgs) ? rawArgs : {};
      const url = str(args, "url");
      const rawOp = str(args, "op");
      if (url === undefined) {
        return err("url is required.");
      }
      const op = parseDbOp(rawOp);
      if (op === undefined) {
        return err("op must be one of: list, get, query, set, update, delete, batch.");
      }

      let writes: Array<ClaudeArtifactDbWrite> | undefined;
      if (args["writes"] !== undefined) {
        if (!Array.isArray(args["writes"])) {
          return err("writes must be an array.");
        }
        writes = [];
        for (const item of args["writes"]) {
          if (!isJsonObject(item)) {
            return err("Each entry in writes must be an object.");
          }
          const wOp = str(item, "op");
          if (wOp !== "set" && wOp !== "update" && wOp !== "delete") {
            return err(
              `Each write op must be set, update, or delete; got "${String(item["op"])}".`,
            );
          }
          const collection = str(item, "collection");
          const docId = str(item, "doc_id") ?? str(item, "docId");
          if (collection === undefined || docId === undefined) {
            return err("Each write requires collection and doc_id.");
          }
          const data = isJsonObject(item["data"]) ? item["data"] : undefined;
          const ifVersion = num(item, "ifVersion") ?? num(item, "if_version");
          const replace = bool(item, "replace");
          writes.push({
            op: wOp,
            collection,
            docId,
            ...(data !== undefined && { data }),
            ...(replace !== undefined && { replace }),
            ...(ifVersion !== undefined && { ifVersion }),
          });
        }
      }

      const data = isJsonObject(args["data"]) ? args["data"] : undefined;
      const query = isJsonObject(args["query"]) ? args["query"] : undefined;
      const result = await host.claudeArtifact({
        action: "db",
        url,
        op,
        ...(str(args, "collection") !== undefined && { collection: str(args, "collection") }),
        ...(str(args, "doc_id") !== undefined && { docId: str(args, "doc_id") }),
        ...(data !== undefined && { data }),
        ...(bool(args, "replace") !== undefined && { replace: bool(args, "replace") }),
        ...(num(args, "if_version") !== undefined && { ifVersion: num(args, "if_version") }),
        ...(query !== undefined && { query }),
        ...(writes !== undefined && { writes }),
      });
      return result.ok ? ok(JSON.stringify(result.data, null, 2)) : err(result.error);
    },
  };

  const commentsTool: ToolRegistration = {
    name: "claude_artifact_comments",
    description:
      "Read, reply to, and resolve comment threads on a Claude artifact through your owner's Claude OAuth sign-in.",
    deferred: true,
    replay: "unsafe",
    parameters: {
      type: "object",
      required: ["url", "action"],
      properties: {
        url: {
          type: "string",
          description: "Claude artifact URL (https://claude.ai/artifact/...) or id.",
        },
        action: {
          type: "string",
          enum: ["list", "reply", "resolve", "unresolve"],
          description: "Comment action to perform.",
        },
        thread_id: {
          type: "string",
          description:
            "Comment thread UUID from action 'list' (required for reply, resolve, unresolve).",
        },
        text: {
          type: "string",
          description: "Reply text (required for action 'reply').",
        },
      },
    },
    async execute(rawArgs) {
      const args = isJsonObject(rawArgs) ? rawArgs : {};
      const url = str(args, "url");
      const op = str(args, "action");
      if (url === undefined) {
        return err("url is required.");
      }
      if (op !== "list" && op !== "reply" && op !== "resolve" && op !== "unresolve") {
        return err("action must be list, reply, resolve, or unresolve.");
      }
      const result = await host.claudeArtifact({
        action: "comments",
        url,
        op,
        ...(str(args, "thread_id") !== undefined && { threadId: str(args, "thread_id") }),
        ...(str(args, "text") !== undefined && { text: str(args, "text") }),
      });
      return result.ok ? ok(JSON.stringify(result.data, null, 2)) : err(result.error);
    },
  };

  return {
    name: "claude-artifacts",
    namespace: {
      name: "claude-artifacts",
      description:
        "Native Claude artifacts: publish, read, update, list, pin, delete, shared ArtifactData databases, and comments.",
    },
    tools: [artifactTool, dataTool, commentsTool],
  };
}

/** Deferred tool for native Radius artifacts (radius.pi.dev/v1/organizations/{id}/artifacts). */
export function radiusArtifactsExtension(host: ArtifactToolHost): Extension {
  const tool: ToolRegistration = {
    name: "radius_artifact",
    description:
      "Use and manage hosted Radius artifacts (radius.pi.dev) directly through your owner's Radius login or API key. Actions: 'list' (filter by view/sort/q/visibility/created_by/cursor), 'summary' (usage summary and org default policies), 'read' (metadata, revision files, and optional file download with path/include_content/saveTo), 'publish' (create a new artifact or publish a new revision to an existing slug from inline content, local file_path, or multi-file files map + optional delete_paths; auto-handles Radius scratch uploads and entrypoints like index.html/index.md/index.mmd/index.csv/index.json/index.cast), 'visibility' (private/organization/public), 'ttl' (reset expiry seconds), 'delete' (permanently removes the artifact), and 'org_policy' (read or update organization default visibility and TTL).",
    deferred: true,
    replay: "unsafe",
    parameters: {
      type: "object",
      required: ["action"],
      properties: {
        action: {
          type: "string",
          enum: ["list", "summary", "read", "publish", "visibility", "ttl", "delete", "org_policy"],
          description: "Radius artifact operation to perform.",
        },
        slug: {
          type: "string",
          description:
            "Artifact slug or Radius artifact URL (required for read, visibility, ttl, delete, and updating an existing artifact).",
        },
        view: {
          type: "string",
          enum: ["active", "expired", "all"],
          description: "list only: artifact retention filter.",
        },
        sort: { type: "string", description: "list only: sort order." },
        q: { type: "string", description: "list only: search query." },
        created_by: { type: "string", description: "list only: filter by creator principal id." },
        cursor: { type: "string", description: "list only: pagination cursor." },
        version: {
          type: "number",
          description: "read only: revision number (defaults to latest).",
        },
        path: {
          type: "string",
          description: "read only: file path within the revision to download.",
        },
        include_content: {
          type: "boolean",
          description: "read only: when true and path is omitted, also downloads the entry file.",
        },
        saveTo: {
          type: "string",
          description: "read only: optional workspace path to save the downloaded file bytes to.",
        },
        title: { type: "string", description: "publish only: artifact title." },
        note: { type: "string", description: "publish only: revision note." },
        visibility: {
          type: "string",
          enum: ["private", "organization", "public"],
          description:
            "list filter, publish visibility, or new visibility for action 'visibility'.",
        },
        ttl_seconds: {
          type: "number",
          description: "publish or ttl: retention TTL in seconds.",
        },
        fresh: {
          type: "boolean",
          description:
            "publish update only: start a clean revision without carrying forward prior files.",
        },
        content: {
          type: "string",
          description: "publish only: inline text content for a single-file artifact.",
        },
        content_type: {
          type: "string",
          description:
            "publish only: MIME type for single-file content (e.g. text/html, text/markdown, text/vnd.mermaid, text/csv, application/vnd.radius-artifact+json, application/x-ndjson, application/x-asciicast).",
        },
        file_path: {
          type: "string",
          description: "publish only: local workspace file path for a single-file publish.",
        },
        files: {
          type: "object",
          description:
            "publish only: map of artifact relative path (must include an entry file such as index.html or index.md) -> inline string, { content, contentType? }, or { path } (local workspace file).",
          additionalProperties: true,
        },
        delete_paths: {
          type: "array",
          items: { type: "string" },
          description:
            "publish multi-file update only: relative paths to delete from the artifact.",
        },
        default_visibility: {
          type: "string",
          enum: ["private", "organization", "public"],
          description: "org_policy only: organization default artifact visibility.",
        },
        default_ttl_seconds: {
          type: "number",
          description: "org_policy only: organization default TTL in seconds.",
        },
        max_ttl_seconds: {
          type: "number",
          description: "org_policy only: organization max TTL in seconds.",
        },
      },
    },
    async execute(rawArgs, api, context) {
      const args = isJsonObject(rawArgs) ? rawArgs : {};
      const action = str(args, "action");
      if (action === undefined) {
        return err("action is required.");
      }

      const parseVisibility = (key: string): RadiusVisibility | undefined => {
        const value = str(args, key);
        return value === "private" || value === "organization" || value === "public"
          ? value
          : undefined;
      };

      switch (action) {
        case "list": {
          const rawView = str(args, "view");
          const view: RadiusArtifactView | undefined =
            rawView === "active" || rawView === "expired" || rawView === "all"
              ? rawView
              : undefined;
          const visibility = parseVisibility("visibility");
          const result = await host.radiusArtifact({
            action: "list",
            ...(view !== undefined && { view }),
            ...(str(args, "sort") !== undefined && { sort: str(args, "sort") }),
            ...(str(args, "q") !== undefined && { q: str(args, "q") }),
            ...(visibility !== undefined && { visibility }),
            ...(str(args, "created_by") !== undefined && { createdBy: str(args, "created_by") }),
            ...(str(args, "cursor") !== undefined && { cursor: str(args, "cursor") }),
          });
          return result.ok ? ok(JSON.stringify(result.data, null, 2)) : err(result.error);
        }

        case "summary": {
          const result = await host.radiusArtifact({ action: "summary" });
          return result.ok ? ok(JSON.stringify(result.data, null, 2)) : err(result.error);
        }

        case "read": {
          const slug = str(args, "slug");
          if (slug === undefined) {
            return err("slug is required for action 'read'.");
          }
          const saveTo = str(args, "saveTo");
          const includeContent = bool(args, "include_content") ?? saveTo !== undefined;
          const result = await host.radiusArtifact({
            action: "read",
            slug,
            ...(num(args, "version") !== undefined && { version: num(args, "version") }),
            ...(str(args, "path") !== undefined && { path: str(args, "path") }),
            ...(includeContent && { includeContent: true }),
          });
          if (!result.ok) {
            return err(result.error);
          }
          return formatDownloadResult(
            "Radius artifact",
            result.data,
            result.file,
            saveTo,
            host,
            context,
          );
        }

        case "publish": {
          const inline = rawStr(args, "content");
          const filePath = str(args, "file_path");
          if (inline !== undefined && filePath !== undefined) {
            return err("Provide either content or file_path, not both.");
          }
          let file: { bytes: Uint8Array; contentType?: string; name?: string } | undefined;
          const explicitType = str(args, "content_type");
          if (filePath !== undefined) {
            const read = await host.readFile(filePath, context, api);
            if ("error" in read) {
              return err(read.error);
            }
            file = {
              bytes: read.bytes,
              name: read.name,
              ...(explicitType !== undefined && { contentType: explicitType }),
            };
          } else if (inline !== undefined) {
            file = {
              bytes: new TextEncoder().encode(inline),
              ...(explicitType !== undefined && { contentType: explicitType }),
            };
          }

          const files: Array<RadiusArtifactFileInput> = [];
          const rawFiles = args["files"];
          if (rawFiles !== undefined) {
            if (!isJsonObject(rawFiles)) {
              return err("files must be an object mapping relative paths to content or { path }.");
            }
            for (const [pubPath, entry] of Object.entries(rawFiles)) {
              if (typeof entry === "string") {
                files.push({ path: pubPath, bytes: new TextEncoder().encode(entry) });
                continue;
              }
              if (!isJsonObject(entry)) {
                return err(`Invalid entry for files["${pubPath}"].`);
              }
              const entryInline = rawStr(entry, "content");
              const entryPath = str(entry, "path");
              const entryType = str(entry, "contentType") ?? str(entry, "content_type");
              if (entryInline !== undefined && entryPath !== undefined) {
                return err(`files["${pubPath}"]: provide either content or path, not both.`);
              }
              if (entryPath !== undefined) {
                const read = await host.readFile(entryPath, context, api);
                if ("error" in read) {
                  return err(read.error);
                }
                files.push({
                  path: pubPath,
                  bytes: read.bytes,
                  ...(entryType !== undefined && { contentType: entryType }),
                });
              } else if (entryInline !== undefined) {
                files.push({
                  path: pubPath,
                  bytes: new TextEncoder().encode(entryInline),
                  ...(entryType !== undefined && { contentType: entryType }),
                });
              } else {
                return err(`files["${pubPath}"] must have content or path.`);
              }
            }
          }

          const deletePaths = strArray(args, "delete_paths");
          const visibility = parseVisibility("visibility");
          const result = await host.radiusArtifact({
            action: "publish",
            ...(str(args, "slug") !== undefined && { slug: str(args, "slug") }),
            ...(str(args, "title") !== undefined && { title: str(args, "title") }),
            ...(str(args, "note") !== undefined && { note: str(args, "note") }),
            ...(visibility !== undefined && { visibility }),
            ...(num(args, "ttl_seconds") !== undefined && { ttlSeconds: num(args, "ttl_seconds") }),
            ...(bool(args, "fresh") !== undefined && { fresh: bool(args, "fresh") }),
            ...(file !== undefined && { file }),
            ...(files.length > 0 && { files }),
            ...(deletePaths !== undefined && deletePaths.length > 0 && { deletePaths }),
          });
          return result.ok ? ok(JSON.stringify(result.data, null, 2)) : err(result.error);
        }

        case "visibility": {
          const slug = str(args, "slug");
          const visibility = parseVisibility("visibility");
          if (slug === undefined || visibility === undefined) {
            return err("slug and visibility (private, organization, or public) are required.");
          }
          const result = await host.radiusArtifact({ action: "visibility", slug, visibility });
          return result.ok ? ok(JSON.stringify(result.data, null, 2)) : err(result.error);
        }

        case "ttl": {
          const slug = str(args, "slug");
          const ttlSeconds = num(args, "ttl_seconds");
          if (slug === undefined || ttlSeconds === undefined) {
            return err("slug and ttl_seconds are required.");
          }
          const result = await host.radiusArtifact({ action: "ttl", slug, ttlSeconds });
          return result.ok ? ok(JSON.stringify(result.data, null, 2)) : err(result.error);
        }

        case "delete": {
          const slug = str(args, "slug");
          if (slug === undefined) {
            return err("slug is required for action 'delete'.");
          }
          const result = await host.radiusArtifact({ action: "delete", slug });
          return result.ok ? ok(JSON.stringify(result.data, null, 2)) : err(result.error);
        }

        case "org_policy": {
          const defaultVisibility = parseVisibility("default_visibility");
          const defaultTtlSeconds = num(args, "default_ttl_seconds");
          const maxTtlSeconds = num(args, "max_ttl_seconds");
          const result = await host.radiusArtifact({
            action: "org_policy",
            ...(defaultVisibility !== undefined && { defaultVisibility }),
            ...(defaultTtlSeconds !== undefined && { defaultTtlSeconds }),
            ...(maxTtlSeconds !== undefined && { maxTtlSeconds }),
          });
          return result.ok ? ok(JSON.stringify(result.data, null, 2)) : err(result.error);
        }

        default:
          return err(`Unknown radius_artifact action "${action}".`);
      }
    },
  };

  return {
    name: "radius-artifacts",
    namespace: {
      name: "radius-artifacts",
      description:
        "Native Radius artifacts: create, publish single or multi-file revisions, read, list, set visibility/TTL, org policies, and delete.",
    },
    tools: [tool],
  };
}
