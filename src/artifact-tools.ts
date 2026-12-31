import type {
  Extension,
  JsonObject,
  ToolExecutionApi,
  ToolExecutionResult,
  ToolRegistration,
} from "@earendil-works/pi-durable";
import {
  guessArtifactContentType,
  isBinaryArtifactContentType,
  parseClaudeArtifactId,
  sha256Hex,
} from "./claude-artifacts.ts";
import type {
  ClaudeArtifactCall,
  ClaudeArtifactDbOp,
  ClaudeArtifactDbWrite,
  ClaudeArtifactPublishFile,
  ClaudeArtifactQuickstartIntent,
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

export type ClaudeArtifactSessionRecord = {
  publishedFiles: Record<string, string>;
  seenVersions: Record<string, string>;
  seenFiles: Record<string, Record<string, string>>;
  refusedContent: Record<string, string>;
};

export type ClaudeArtifactSessionStore = {
  load: () => ClaudeArtifactSessionRecord | undefined;
  save: (record: ClaudeArtifactSessionRecord) => void;
};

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
  claudeSession?: ClaudeArtifactSessionStore;
};

function emptySession(): ClaudeArtifactSessionRecord {
  return {
    publishedFiles: {},
    seenVersions: {},
    seenFiles: {},
    refusedContent: {},
  };
}

function normalizeFileKey(path: string): string {
  return path.trim().replaceAll("\\", "/").replace(/^\.\//, "");
}

function normalizePublishedPath(path: string): string {
  return path.trim().replaceAll("\\", "/").replace(/^\/+/, "");
}

function bytesToBase64(bytes: Uint8Array): string {
  const chunkSize = 32_768;
  const chunks: Array<string> = [];
  for (let i = 0; i < bytes.length; i += chunkSize) {
    chunks.push(String.fromCharCode(...bytes.subarray(i, i + chunkSize)));
  }
  return btoa(chunks.join(""));
}

function hasNulByte(bytes: Uint8Array): boolean {
  const limit = Math.min(bytes.byteLength, 8192);
  for (let i = 0; i < limit; i += 1) {
    if (bytes[i] === 0) {
      return true;
    }
  }
  return false;
}

function applyTextEdits(
  source: string,
  edits: ReadonlyArray<{ oldStr: string; newStr: string }>,
): { ok: true; text: string } | { ok: false; error: string } {
  let current = source;
  for (let i = 0; i < edits.length; i += 1) {
    const edit = edits[i];
    if (edit === undefined || edit.oldStr === "") {
      return { ok: false, error: `edits[${i}].old_str must be a non-empty string.` };
    }
    const first = current.indexOf(edit.oldStr);
    if (first < 0) {
      return {
        ok: false,
        error: `edits[${i}] failed: old_str was not found in the file. Nothing was changed or published.`,
      };
    }
    const second = current.indexOf(edit.oldStr, first + 1);
    if (second >= 0) {
      return {
        ok: false,
        error: `edits[${i}] failed: old_str matched more than once in the file; include more surrounding context. Nothing was changed or published.`,
      };
    }
    current = `${current.slice(0, first)}${edit.newStr}${current.slice(first + edit.oldStr.length)}`;
  }
  return { ok: true, text: current };
}

function extractHashMap(value: unknown): Record<string, string> {
  const entries: Array<readonly [string, string]> = [];
  if (isJsonObject(value)) {
    for (const [k, v] of Object.entries(value)) {
      if (typeof v === "string" && v !== "") {
        entries.push([k, v]);
      }
    }
  }
  return Object.fromEntries(entries);
}

function readVersionField(data: JsonObject): string | undefined {
  const value = data["version"] ?? data["ver"];
  if (typeof value === "string" && value.trim() !== "") {
    return value.trim();
  }
  if (typeof value === "number" && Number.isFinite(value)) {
    return String(value);
  }
  return undefined;
}

function parseQuickstartIntent(
  value: string | undefined,
): ClaudeArtifactQuickstartIntent | undefined {
  switch (value) {
    case "document":
    case "slides":
    case "design":
    case "other":
      return value;
    default:
      return undefined;
  }
}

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
  let memorySession = emptySession();
  const loadSession = (): ClaudeArtifactSessionRecord => {
    const stored = host.claudeSession?.load();
    if (stored === undefined) {
      return memorySession;
    }
    return {
      publishedFiles: { ...stored.publishedFiles },
      seenVersions: { ...stored.seenVersions },
      seenFiles: Object.fromEntries(
        Object.entries(stored.seenFiles).map(([id, map]) => [id, { ...map }]),
      ),
      refusedContent: { ...stored.refusedContent },
    };
  };
  const saveSession = (next: ClaudeArtifactSessionRecord): void => {
    memorySession = next;
    host.claudeSession?.save(next);
  };

  const artifactTool: ToolRegistration = {
    name: "claude_artifact",
    description:
      "Use and manage hosted Claude artifacts (claude.ai/artifact/...) directly through your owner's Claude OAuth sign-in, without a browser or Mac runner. Actions: 'list' (scope: mine/shared/all, optional search/limit/page_token), 'read' (metadata, capabilities, and HTML or specific file path; pass saveTo to save locally), 'list_files' (files and SHA-256 hashes), 'publish' (create a new artifact, start from a type_url, or update an existing url in place from inline content, a local file_path with optional edits, and/or multi-file files map including binary files and null entries to delete files; republishing the same file_path updates the same artifact and checks for outside changes before overwriting), 'pin' / 'unpin' (sidebar pin), 'delete' (permanently removes the artifact; waits for your owner's approval), 'contract' (fetches the live runtime capability guidance or capability .d.ts definitions), 'connectors' (lists this account's claude.ai connectors by displayName for claude.use('mcp')), 'quickstart' / 'list_types' / 'describe_type' (discover and inspect official Artifact types/templates).",
    deferred: true,
    replay: "unsafe",
    parameters: {
      type: "object",
      required: ["action"],
      properties: {
        action: {
          type: "string",
          enum: [
            "list",
            "read",
            "list_files",
            "publish",
            "pin",
            "unpin",
            "delete",
            "contract",
            "connectors",
            "list_types",
            "describe_type",
            "quickstart",
          ],
          description: "Artifact operation to perform.",
        },
        url: {
          type: "string",
          description:
            "Claude artifact URL (https://claude.ai/artifact/[slug-]<id> or /code/artifact/<uuid>) or id. Required for read, list_files, pin, unpin, delete, and updating an artifact this conversation did not publish.",
        },
        reason: {
          type: "string",
          description:
            "delete only: what your owner reads on the card that asks for their yes, away from this conversation and maybe hours later, on why the artifact is to go.",
        },
        type_url: {
          type: "string",
          description:
            "Artifact type URL from list_types or quickstart (required for describe_type; pass on publish to create a new artifact from that type).",
        },
        type_query: {
          type: "string",
          description:
            "list_types only: case-insensitive filter across type titles and descriptions.",
        },
        intent: {
          type: "string",
          enum: ["document", "slides", "design", "other"],
          description: "quickstart only: what is being made (document, slides, design, or other).",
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
          description:
            "publish only: local workspace file path to publish as index.html. Republishing the same file_path updates the same artifact URL in place.",
        },
        edits: {
          type: "array",
          description:
            "publish with file_path only: exact single-occurrence { old_str, new_str } replacements applied in order all-or-none, published, and saved back to file_path on success. Not allowed with type_url or files.",
          items: {
            type: "object",
            required: ["old_str", "new_str"],
            properties: {
              old_str: { type: "string" },
              new_str: { type: "string" },
            },
          },
        },
        files: {
          type: "object",
          description:
            "publish only: map of published relative path -> inline string, { content, contentType? }, { path/from, contentType? } (local file, binary-safe via base64), or null (removes that path when updating an existing artifact).",
          additionalProperties: true,
        },
        overwrite_unread: {
          type: "array",
          items: { type: "string" },
          description:
            "publish with files on an existing artifact: published paths this call may replace or remove even if this session has not read or listed them yet.",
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
            "publish only: runtime capabilities map (e.g. { db: {} }). Read the artifact-capabilities skill and call action 'contract' first.",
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
          type: "string",
          description:
            "publish update only: expected live version string (e.g. '1798113382-e5e1'); checked automatically from session history when omitted.",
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

      if (action === "connectors") {
        const result = await host.claudeArtifact({ action: "connectors" });
        return result.ok ? ok(JSON.stringify(result.data, null, 2)) : err(result.error);
      }

      if (action === "list_types") {
        const result = await host.claudeArtifact({
          action: "list_types",
          ...(str(args, "type_query") !== undefined && { typeQuery: str(args, "type_query") }),
        });
        return result.ok ? ok(JSON.stringify(result.data, null, 2)) : err(result.error);
      }

      if (action === "describe_type") {
        const typeUrl = str(args, "type_url");
        if (typeUrl === undefined) {
          return err("type_url is required for action 'describe_type'.");
        }
        const result = await host.claudeArtifact({ action: "describe_type", typeUrl });
        return result.ok ? ok(JSON.stringify(result.data, null, 2)) : err(result.error);
      }

      if (action === "quickstart") {
        const intent = parseQuickstartIntent(str(args, "intent"));
        if (intent === undefined) {
          return err("intent must be one of: document, slides, design, other.");
        }
        const result = await host.claudeArtifact({ action: "quickstart", intent });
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
        const artifactId =
          typeof result.data["artifact_id"] === "string" ? result.data["artifact_id"] : undefined;
        const version = readVersionField(result.data);
        if (artifactId !== undefined) {
          const session = loadSession();
          if (version !== undefined) {
            session.seenVersions[artifactId] = version;
          }
          const hashes = extractHashMap(result.data["file_hashes"]);
          if (Object.keys(hashes).length > 0) {
            session.seenFiles[artifactId] = { ...(session.seenFiles[artifactId] ?? {}), ...hashes };
          }
          delete session.refusedContent[artifactId];
          saveSession(session);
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

      if (action === "list_files") {
        const url = str(args, "url");
        if (url === undefined) {
          return err("url is required for action 'list_files'.");
        }
        const result = await host.claudeArtifact({ action: "list_files", url });
        if (!result.ok) {
          return err(result.error);
        }
        const artifactId =
          typeof result.data["artifact_id"] === "string" ? result.data["artifact_id"] : undefined;
        if (artifactId !== undefined) {
          const session = loadSession();
          const hashes = extractHashMap(result.data["file_hashes"]);
          if (Object.keys(hashes).length > 0) {
            session.seenFiles[artifactId] = { ...(session.seenFiles[artifactId] ?? {}), ...hashes };
            saveSession(session);
          }
        }
        return ok(JSON.stringify(result.data, null, 2));
      }

      if (action === "pin" || action === "unpin" || action === "delete") {
        const url = str(args, "url");
        if (url === undefined) {
          return err(`url is required for action '${action}'.`);
        }
        const result = await host.claudeArtifact({ action, url });
        if (result.ok && action === "delete") {
          const deletedId =
            typeof result.data["artifact_id"] === "string" ? result.data["artifact_id"] : undefined;
          if (deletedId !== undefined) {
            const session = loadSession();
            delete session.seenVersions[deletedId];
            delete session.seenFiles[deletedId];
            delete session.refusedContent[deletedId];
            for (const [key, id] of Object.entries(session.publishedFiles)) {
              if (id === deletedId) {
                delete session.publishedFiles[key];
              }
            }
            saveSession(session);
          }
        }
        return result.ok ? ok(JSON.stringify(result.data, null, 2)) : err(result.error);
      }

      if (action === "publish") {
        const typeUrl = str(args, "type_url");
        let content = rawStr(args, "content");
        const filePath = str(args, "file_path");
        const rawEdits = args["edits"];
        if (content !== undefined && filePath !== undefined) {
          return err("Provide either content or file_path, not both.");
        }
        if (rawEdits !== undefined && filePath === undefined) {
          return err("edits requires file_path.");
        }
        if (rawEdits !== undefined && (typeUrl !== undefined || args["files"] !== undefined)) {
          return err("edits cannot be combined with type_url or files.");
        }

        let editedBytesToSave: Uint8Array | undefined;
        let primaryFileHash: string | undefined;
        if (filePath !== undefined) {
          const read = await host.readFile(filePath, context, api);
          if ("error" in read) {
            return err(read.error);
          }
          content = new TextDecoder().decode(read.bytes);
          if (rawEdits !== undefined) {
            if (!Array.isArray(rawEdits) || rawEdits.length === 0) {
              return err("edits must be a non-empty array of { old_str, new_str }.");
            }
            const parsedEdits: Array<{ oldStr: string; newStr: string }> = [];
            for (const item of rawEdits) {
              if (!isJsonObject(item)) {
                return err("Each entry in edits must be an object with old_str and new_str.");
              }
              const oldStr = rawStr(item, "old_str");
              const newStr = rawStr(item, "new_str");
              if (oldStr === undefined || newStr === undefined) {
                return err("Each entry in edits requires string old_str and new_str.");
              }
              parsedEdits.push({ oldStr, newStr });
            }
            const applied = applyTextEdits(content, parsedEdits);
            if (!applied.ok) {
              return err(applied.error);
            }
            content = applied.text;
            editedBytesToSave = new TextEncoder().encode(content);
            primaryFileHash = await sha256Hex(editedBytesToSave);
          } else {
            primaryFileHash = await sha256Hex(read.bytes);
          }
        } else if (content !== undefined) {
          primaryFileHash = await sha256Hex(content);
        }

        const files: Array<ClaudeArtifactPublishFile> = [];
        const writtenFileHashes: Record<string, string> = {};
        const deletedFilePaths: Array<string> = [];
        if (primaryFileHash !== undefined) {
          writtenFileHashes["index.html"] = primaryFileHash;
        }
        const rawFiles = args["files"];
        if (rawFiles !== undefined && rawFiles !== null) {
          if (!isJsonObject(rawFiles)) {
            return err(
              "files must be an object mapping published paths to content, { path/from }, or null.",
            );
          }
          for (const [rawPubPath, entry] of Object.entries(rawFiles)) {
            const pubPath = normalizePublishedPath(rawPubPath);
            if (entry === null) {
              files.push({ path: pubPath, delete: true });
              deletedFilePaths.push(pubPath);
              continue;
            }
            if (typeof entry === "string") {
              files.push({ path: pubPath, content: entry });
              writtenFileHashes[pubPath] = await sha256Hex(entry);
              continue;
            }
            if (!isJsonObject(entry)) {
              return err(`Invalid entry for files["${pubPath}"].`);
            }
            const inline = rawStr(entry, "content");
            const localPath = str(entry, "path") ?? str(entry, "from");
            const contentType = str(entry, "contentType") ?? str(entry, "content_type");
            if (inline !== undefined && localPath !== undefined) {
              return err(`files["${pubPath}"]: provide either content or path/from, not both.`);
            }
            if (localPath !== undefined) {
              const read = await host.readFile(localPath, context, api);
              if ("error" in read) {
                return err(read.error);
              }
              const resolvedType = guessArtifactContentType(pubPath, contentType);
              const binary = isBinaryArtifactContentType(resolvedType) || hasNulByte(read.bytes);
              files.push({
                path: pubPath,
                content: binary ? bytesToBase64(read.bytes) : new TextDecoder().decode(read.bytes),
                contentType:
                  binary && resolvedType.startsWith("text/")
                    ? "application/octet-stream"
                    : resolvedType,
              });
              writtenFileHashes[pubPath] = await sha256Hex(read.bytes);
            } else if (inline !== undefined) {
              files.push({
                path: pubPath,
                content: inline,
                ...(contentType !== undefined && { contentType }),
              });
              writtenFileHashes[pubPath] = await sha256Hex(inline);
            } else {
              return err(`files["${pubPath}"] must have content, path/from, or null.`);
            }
          }
        }

        const session = loadSession();
        const fileKey = filePath !== undefined ? normalizeFileKey(filePath) : undefined;
        let targetUrl = str(args, "url");
        if (targetUrl === undefined && typeUrl === undefined && fileKey !== undefined) {
          const rememberedId = session.publishedFiles[fileKey];
          if (rememberedId !== undefined) {
            targetUrl = rememberedId;
          }
        }

        const force = bool(args, "force") === true;
        let baseVersion = str(args, "base_version") ?? num(args, "base_version");
        let targetUuid: string | undefined;
        if (targetUrl !== undefined) {
          try {
            targetUuid = parseClaudeArtifactId(targetUrl);
          } catch (error) {
            return err(error instanceof Error ? error.message : String(error));
          }
        }

        const proposedDigest = await sha256Hex(
          JSON.stringify({
            content: content ?? null,
            files: files.map((item) =>
              "delete" in item
                ? [item.path, null]
                : [item.path, writtenFileHashes[item.path] ?? item.content],
            ),
          }),
        );

        if (targetUuid !== undefined && !force) {
          const liveProbe = await host.claudeArtifact({ action: "list_files", url: targetUuid });
          if (liveProbe.ok) {
            const liveVersion = readVersionField(liveProbe.data);
            const liveHashes = extractHashMap(liveProbe.data["file_hashes"]);
            const seenVersion = session.seenVersions[targetUuid];
            const explicitMismatch =
              baseVersion !== undefined &&
              liveVersion !== undefined &&
              String(baseVersion) !== liveVersion;
            const sessionMismatch = liveVersion !== undefined && seenVersion !== liveVersion;

            if (explicitMismatch || sessionMismatch) {
              const liveRead = await host.claudeArtifact({ action: "read", url: targetUuid });
              const refreshedHashes = { ...liveHashes };
              if (liveRead.ok) {
                Object.assign(refreshedHashes, extractHashMap(liveRead.data["file_hashes"]));
              }
              const refreshedVersion =
                (liveRead.ok ? readVersionField(liveRead.data) : undefined) ?? liveVersion;
              if (refreshedVersion !== undefined) {
                session.seenVersions[targetUuid] = refreshedVersion;
              }
              if (Object.keys(refreshedHashes).length > 0) {
                session.seenFiles[targetUuid] = {
                  ...(session.seenFiles[targetUuid] ?? {}),
                  ...refreshedHashes,
                };
              }
              session.refusedContent[targetUuid] = proposedDigest;
              saveSession(session);

              let liveSection = "";
              if (liveRead.ok && liveRead.file !== undefined) {
                const decoded = new TextDecoder().decode(liveRead.file.bytes);
                const snippet =
                  decoded.length > MAX_INLINE_CHARS
                    ? `${decoded.slice(0, MAX_INLINE_CHARS)}\n… (truncated; ${liveRead.file.bytes.byteLength} bytes total; call read with saveTo to inspect the rest)`
                    : decoded;
                liveSection = `\n\nLive ${liveRead.file.path} (now counted as viewed):\n${snippet}`;
              }
              const why = explicitMismatch
                ? `live version is ${liveVersion}, but base_version was ${String(baseVersion)}`
                : seenVersion === undefined
                  ? `this session has not read or published live version ${liveVersion} yet`
                  : `live version changed from ${seenVersion} to ${liveVersion} outside this session`;
              return err(
                `Not published: ${why}. Merge your edits onto the live page below and publish again without resending the exact refused content unchanged (or pass force: true to overwrite).${liveSection}`,
              );
            }

            if (session.refusedContent[targetUuid] === proposedDigest) {
              delete session.refusedContent[targetUuid];
              saveSession(session);
              return err(
                "Not published: this is the exact same content that was just refused. Merge your changes onto the live version instead of resending unchanged (retrying again will send it through).",
              );
            }

            if (files.length > 0) {
              const overwriteUnread = new Set(
                (strArray(args, "overwrite_unread") ?? []).map(normalizePublishedPath),
              );
              const seenMap = session.seenFiles[targetUuid] ?? {};
              const unread: Array<string> = [];
              const changed: Array<string> = [];
              for (const item of files) {
                const p = normalizePublishedPath(item.path);
                const liveHash = liveHashes[p];
                if (liveHash === undefined) {
                  continue;
                }
                const seenHash = seenMap[p];
                if (seenHash === undefined) {
                  if (!overwriteUnread.has(p)) {
                    unread.push(p);
                  }
                } else if (seenHash !== liveHash) {
                  changed.push(p);
                }
              }
              if (changed.length > 0 || unread.length > 0) {
                const parts: Array<string> = [];
                if (changed.length > 0) {
                  parts.push(`changed on the live artifact since last read: ${changed.join(", ")}`);
                }
                if (unread.length > 0) {
                  parts.push(
                    `already on the live artifact and unread in this session: ${unread.join(", ")} (read them first or pass overwrite_unread)`,
                  );
                }
                return err(`Not published: ${parts.join("; ")}.`);
              }
            }

            if (baseVersion === undefined && liveVersion !== undefined) {
              baseVersion = liveVersion;
            }
          }
        }

        const capabilities = isJsonObject(args["capabilities"]) ? args["capabilities"] : undefined;
        const result = await host.claudeArtifact({
          action: "publish",
          ...(targetUrl !== undefined && { url: targetUrl }),
          ...(typeUrl !== undefined && { typeUrl }),
          ...(content !== undefined && { content }),
          ...(files.length > 0 && { files }),
          ...(str(args, "title") !== undefined && { title: str(args, "title") }),
          ...(str(args, "description") !== undefined && { description: str(args, "description") }),
          ...(str(args, "icon") !== undefined && { icon: str(args, "icon") }),
          ...(str(args, "label") !== undefined && { label: str(args, "label") }),
          ...(capabilities !== undefined && { capabilities }),
          ...(str(args, "contract") !== undefined && { contract: str(args, "contract") }),
          ...(baseVersion !== undefined && { baseVersion }),
          ...(force && { force: true }),
          ...(bool(args, "pin") !== undefined && { pin: bool(args, "pin") }),
        });
        if (!result.ok) {
          return err(result.error);
        }

        if (editedBytesToSave !== undefined && filePath !== undefined) {
          const writeProblem = await host.writeFile(filePath, editedBytesToSave, context);
          if (writeProblem !== undefined) {
            return ok(
              `${JSON.stringify(result.data, null, 2)}\n\nNote: published successfully, but could not save edited file back to ${filePath}: ${writeProblem}`,
            );
          }
        }

        const outId =
          typeof result.data["artifact_id"] === "string" ? result.data["artifact_id"] : targetUuid;
        const outVersion = readVersionField(result.data);
        if (outId !== undefined) {
          const updatedSession = loadSession();
          if (fileKey !== undefined && typeUrl === undefined) {
            updatedSession.publishedFiles[fileKey] = outId;
          }
          if (outVersion !== undefined) {
            updatedSession.seenVersions[outId] = outVersion;
          }
          const nextFiles = {
            ...(updatedSession.seenFiles[outId] ?? {}),
            ...writtenFileHashes,
          };
          for (const removed of deletedFilePaths) {
            delete nextFiles[removed];
          }
          updatedSession.seenFiles[outId] = nextFiles;
          delete updatedSession.refusedContent[outId];
          saveSession(updatedSession);
        }
        return ok(JSON.stringify(result.data, null, 2));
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
