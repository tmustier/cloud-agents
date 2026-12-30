import type { JsonObject } from "@earendil-works/pi-durable";
import { formatError, isJsonObject, parseJsonObject, tryParseJsonObject } from "./parse.ts";

// Observed from Claude Code 2.1.358 (`claude mcp serve`, CLAUDE_CODE_ARTIFACT=1):
// Artifact API traffic goes to api.anthropic.com/api/frame/* using the Anthropic OAuth token.
const ANTHROPIC = "https://api.anthropic.com";
const USER_AGENT = "claude-cli/2.1.358 (external, mcp)";
const CLIENT_VERSION = "2.1.358";
// agent-default (not a user rule): 2026-12-30 — multi-file publishes and reads may take up to a minute.
const TIMEOUT_MS = 60_000;

const BASE58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const BASE58_RE = /^[1-9A-HJ-NP-Za-km-z]{20,22}$/;
const SLUG_BASE58_RE = /(?:^|-)([1-9A-HJ-NP-Za-km-z]{20,22})$/;
const CONTRACT_RE = /^(?:latest|(?:0|[1-9]\d{0,3})\.(?:0|[1-9]\d{0,4})\.(?:0|[1-9]\d{0,5}))$/;
const CAPABILITY_RE = /^[a-z][a-z0-9]{0,23}$/;

export type ClaudeArtifactScope = "mine" | "shared" | "all";
export type ClaudeArtifactDbOp = "list" | "get" | "query" | "set" | "update" | "delete" | "batch";
export type ClaudeArtifactQuickstartIntent = "document" | "slides" | "design" | "other";

export type ClaudeArtifactPublishFile =
  | {
      path: string;
      content: string;
      contentType?: string;
    }
  | {
      path: string;
      delete: true;
    };

export type ClaudeArtifactDbWrite = {
  op: "set" | "update" | "delete";
  collection: string;
  docId: string;
  data?: JsonObject;
  replace?: boolean;
  ifVersion?: number;
};

export type ClaudeArtifactCall =
  | {
      action: "list";
      scope?: ClaudeArtifactScope;
      search?: string;
      limit?: number;
      pageToken?: string;
    }
  | { action: "read"; url: string; path?: string }
  | { action: "list_files"; url: string }
  | {
      action: "publish";
      url?: string;
      typeUrl?: string;
      content?: string;
      files?: ReadonlyArray<ClaudeArtifactPublishFile>;
      title?: string;
      description?: string;
      icon?: string;
      label?: string;
      capabilities?: JsonObject;
      contract?: string;
      baseVersion?: number | string;
      force?: boolean;
      pin?: boolean;
    }
  | { action: "pin"; url: string }
  | { action: "unpin"; url: string }
  | { action: "delete"; url: string }
  | { action: "contract"; version?: string; capability?: string }
  | { action: "connectors" }
  | { action: "list_types"; typeQuery?: string }
  | { action: "describe_type"; typeUrl: string }
  | { action: "quickstart"; intent: ClaudeArtifactQuickstartIntent }
  | {
      action: "db";
      url: string;
      op: ClaudeArtifactDbOp;
      collection?: string;
      docId?: string;
      data?: JsonObject;
      replace?: boolean;
      ifVersion?: number;
      query?: JsonObject;
      writes?: ReadonlyArray<ClaudeArtifactDbWrite>;
    }
  | {
      action: "comments";
      url: string;
      op: "list" | "reply" | "resolve" | "unresolve";
      threadId?: string;
      text?: string;
    };

/** Non-recursive RPC wire shape for Cloudflare Workers RPC (avoids recursive JsonValue serialization). */
export type ClaudeArtifactRpcCall =
  | Extract<
      ClaudeArtifactCall,
      {
        action:
          | "list"
          | "read"
          | "list_files"
          | "pin"
          | "unpin"
          | "delete"
          | "contract"
          | "connectors"
          | "list_types"
          | "describe_type"
          | "quickstart"
          | "comments";
      }
    >
  | (Omit<Extract<ClaudeArtifactCall, { action: "publish" }>, "capabilities"> & {
      capabilitiesJson?: string;
    })
  | (Omit<Extract<ClaudeArtifactCall, { action: "db" }>, "data" | "query" | "writes"> & {
      dataJson?: string;
      queryJson?: string;
      writes?: ReadonlyArray<Omit<ClaudeArtifactDbWrite, "data"> & { dataJson?: string }>;
    });

export function encodeClaudeArtifactRpcCall(call: ClaudeArtifactCall): ClaudeArtifactRpcCall {
  if (call.action === "publish") {
    const { capabilities, ...rest } = call;
    return {
      ...rest,
      ...(capabilities !== undefined && { capabilitiesJson: JSON.stringify(capabilities) }),
    };
  }
  if (call.action === "db") {
    const { data, query, writes, ...rest } = call;
    return {
      ...rest,
      ...(data !== undefined && { dataJson: JSON.stringify(data) }),
      ...(query !== undefined && { queryJson: JSON.stringify(query) }),
      ...(writes !== undefined && {
        writes: writes.map(({ data: wData, ...wRest }) => ({
          ...wRest,
          ...(wData !== undefined && { dataJson: JSON.stringify(wData) }),
        })),
      }),
    };
  }
  return call;
}

export function decodeClaudeArtifactRpcCall(call: ClaudeArtifactRpcCall): ClaudeArtifactCall {
  if (call.action === "publish") {
    const { capabilitiesJson, ...rest } = call;
    return {
      ...rest,
      ...(capabilitiesJson !== undefined && { capabilities: parseJsonObject(capabilitiesJson) }),
    };
  }
  if (call.action === "db") {
    const { dataJson, queryJson, writes, ...rest } = call;
    return {
      ...rest,
      ...(dataJson !== undefined && { data: parseJsonObject(dataJson) }),
      ...(queryJson !== undefined && { query: parseJsonObject(queryJson) }),
      ...(writes !== undefined && {
        writes: writes.map(({ dataJson: wDataJson, ...wRest }) => ({
          ...wRest,
          ...(wDataJson !== undefined && { data: parseJsonObject(wDataJson) }),
        })),
      }),
    };
  }
  return call;
}

export type ClaudeArtifactResult =
  | {
      ok: true;
      data: JsonObject;
      file?: { path: string; contentType: string; bytes: Uint8Array };
    }
  | { ok: false; error: string };

export function base58ToUuid(encoded: string): string {
  if (!BASE58_RE.test(encoded)) {
    throw new Error(`Invalid Claude artifact short id "${encoded}".`);
  }
  let value = 0n;
  for (const ch of encoded) {
    const idx = BASE58.indexOf(ch);
    if (idx < 0) {
      throw new Error(`Invalid base58 character "${ch}".`);
    }
    value = value * 58n + BigInt(idx);
  }
  const hex = value.toString(16).padStart(32, "0");
  if (hex.length > 32) {
    throw new Error(`Claude artifact short id "${encoded}" overflows a 128-bit UUID.`);
  }
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}

export function uuidToBase58(uuid: string): string {
  const normalized = uuid.trim().toLowerCase();
  if (!UUID_RE.test(normalized)) {
    throw new Error(`Invalid UUID "${uuid}".`);
  }
  let value = BigInt(`0x${normalized.replaceAll("-", "")}`);
  const chars: Array<string> = [];
  while (value > 0n) {
    const rem = Number(value % 58n);
    chars.push(BASE58[rem] ?? "1");
    value /= 58n;
  }
  while (chars.length < 22) {
    chars.push(BASE58[0] ?? "1");
  }
  return chars.reverse().join("");
}

/** Parses a claude.ai/artifact/[slug-]<base58>, claude.ai/code/artifact/<uuid>, bare base58 id, or bare UUID into a lowercase UUID. */
export function parseClaudeArtifactId(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed === "") {
    throw new Error("Claude artifact URL or id is required.");
  }
  if (UUID_RE.test(trimmed)) {
    return trimmed.toLowerCase();
  }
  if (BASE58_RE.test(trimmed)) {
    return base58ToUuid(trimmed);
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error(`Expected a claude.ai artifact URL or UUID, got "${raw}".`);
  }
  const match = /^\/(?:code\/)?artifact\/([^/?#]+)/i.exec(parsed.pathname);
  const id = match?.[1];
  if (id === undefined) {
    throw new Error(`URL "${raw}" is not a Claude artifact link.`);
  }
  if (UUID_RE.test(id)) {
    return id.toLowerCase();
  }
  if (BASE58_RE.test(id)) {
    return base58ToUuid(id);
  }
  const slugMatch = SLUG_BASE58_RE.exec(id);
  if (slugMatch?.[1] !== undefined) {
    return base58ToUuid(slugMatch[1]);
  }
  throw new Error(`Unrecognized Claude artifact id "${id}" in "${raw}".`);
}

export const claudeArtifactUrl = (uuid: string): string =>
  `https://claude.ai/artifact/${uuidToBase58(uuid)}`;

export const claudeArtifactTypeUrl = (uuid: string): string =>
  `https://claude.ai/code/artifact/${uuid.trim().toLowerCase()}`;

function normalizeArtifactFilePath(raw: string): string {
  const trimmed = raw.trim().replaceAll("\\", "/").replace(/^\/+/, "");
  if (trimmed === "") {
    throw new Error("Artifact file path cannot be empty.");
  }
  const parts = trimmed.split("/");
  for (const part of parts) {
    if (part === "" || part === "." || part === ".." || part.includes("\0")) {
      throw new Error(`Invalid artifact file path "${raw}".`);
    }
  }
  return parts.join("/");
}

export function guessArtifactContentType(path: string, explicit?: string): string {
  if (explicit !== undefined && explicit.trim() !== "") {
    return explicit.trim();
  }
  const ext = path.split(".").at(-1)?.toLowerCase();
  switch (ext) {
    case "html":
    case "htm":
      return "text/html";
    case "css":
      return "text/css";
    case "js":
    case "mjs":
      return "text/javascript";
    case "json":
      return "application/json";
    case "md":
    case "markdown":
      return "text/markdown";
    case "svg":
      return "image/svg+xml";
    case "csv":
      return "text/csv";
    case "xml":
      return "application/xml";
    case "png":
      return "image/png";
    case "jpg":
    case "jpeg":
      return "image/jpeg";
    case "gif":
      return "image/gif";
    case "webp":
      return "image/webp";
    case "avif":
      return "image/avif";
    case "ico":
      return "image/x-icon";
    case "pdf":
      return "application/pdf";
    case "woff":
      return "font/woff";
    case "woff2":
      return "font/woff2";
    case "ttf":
      return "font/ttf";
    case "otf":
      return "font/otf";
    case "mp4":
      return "video/mp4";
    case "webm":
      return "video/webm";
    case "mp3":
      return "audio/mpeg";
    case "wav":
      return "audio/wav";
    case "ogg":
      return "audio/ogg";
    case "wasm":
      return "application/wasm";
    case "zip":
      return "application/zip";
    case "bin":
      return "application/octet-stream";
    default:
      return "text/plain; charset=utf-8";
  }
}

export function isBinaryArtifactContentType(contentType: string): boolean {
  const base = contentType.split(";")[0]?.trim().toLowerCase() ?? "";
  if (
    base.startsWith("text/") ||
    base === "application/json" ||
    base === "application/javascript" ||
    base === "application/xml" ||
    base === "image/svg+xml" ||
    base.endsWith("+json") ||
    base.endsWith("+xml")
  ) {
    return false;
  }
  return base !== "";
}

export async function sha256Hex(input: Uint8Array | string): Promise<string> {
  const bytes = typeof input === "string" ? new TextEncoder().encode(input) : input;
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const digest = await crypto.subtle.digest("SHA-256", copy);
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

export type FileHashMap = Record<string, string>;

function extractFileHashes(files: unknown): FileHashMap {
  const entries: Array<readonly [string, string]> = [];
  if (Array.isArray(files)) {
    for (const row of files) {
      if (!isJsonObject(row)) {
        continue;
      }
      const path = typeof row["path"] === "string" ? row["path"] : undefined;
      const sha = typeof row["sha256"] === "string" ? row["sha256"] : undefined;
      if (path !== undefined && sha !== undefined && sha !== "") {
        entries.push([path, sha]);
      }
    }
  }
  return Object.fromEntries(entries);
}

function normalizeTypeRow(row: unknown): JsonObject | undefined {
  if (!isJsonObject(row)) {
    return undefined;
  }
  const rawId = row["slug"] ?? row["id"] ?? row["uuid"];
  const id = typeof rawId === "string" && UUID_RE.test(rawId) ? rawId.toLowerCase() : undefined;
  return {
    ...row,
    ...(id !== undefined && { id, type_url: claudeArtifactTypeUrl(id) }),
  };
}

function extractTitle(html: string): string | undefined {
  const match = /<title[^>]*>([^<]{1,120})<\/title>/i.exec(html.slice(0, 8192));
  const found = match?.[1]?.replaceAll(/\s+/g, " ").trim();
  return found !== undefined && found !== "" ? found : undefined;
}

function normalizeDbPath(collection: string | undefined, docId: string | undefined): string {
  const col = collection?.trim() ?? "";
  const id = docId?.trim() ?? "";
  if (col === "" || id === "") {
    throw new Error("Both collection and doc_id are required for this database operation.");
  }
  if (col.includes("/") || id.includes("/") || col.includes("..") || id.includes("..")) {
    throw new Error(`Invalid collection/doc_id "${col}/${id}".`);
  }
  return `${col}/${id}`;
}

async function readErrorBody(response: Response): Promise<string> {
  const text = await response.text().catch(() => "");
  const parsed = tryParseJsonObject(text);
  if (parsed !== undefined) {
    const err = parsed["error"];
    if (isJsonObject(err) && typeof err["message"] === "string") {
      return err["message"];
    }
    if (typeof err === "string" && err !== "") {
      return err;
    }
    if (typeof parsed["message"] === "string" && parsed["message"] !== "") {
      return parsed["message"];
    }
    if (typeof parsed["reason"] === "string" && parsed["reason"] !== "") {
      return parsed["reason"];
    }
  }
  return text.trim().slice(0, 300) || `HTTP ${response.status}`;
}

function readVersion(value: unknown): string | undefined {
  if (typeof value === "number" && Number.isFinite(value)) {
    return String(value);
  }
  if (typeof value === "string" && value.trim() !== "") {
    return value.trim();
  }
  return undefined;
}

function encodeSegments(path: string): string {
  return path
    .split("/")
    .map((segment) => encodeURIComponent(segment))
    .join("/");
}

function normalizeArtifactRow(row: unknown, source?: string): JsonObject | undefined {
  if (!isJsonObject(row)) {
    return undefined;
  }
  const rawId = row["id"] ?? row["slug"] ?? row["uuid"];
  const id = typeof rawId === "string" && UUID_RE.test(rawId) ? rawId.toLowerCase() : undefined;
  return {
    ...row,
    ...(id !== undefined && { id, url: claudeArtifactUrl(id) }),
    ...(source !== undefined && { scope: source }),
  };
}

export async function runClaudeArtifact(
  accessToken: string,
  call: ClaudeArtifactCall,
  options: {
    fetch?: typeof fetch;
    baseUrl?: string;
    contentHostTemplate?: (uuid: string) => string;
    sessionId?: string;
  } = {},
): Promise<ClaudeArtifactResult> {
  const doFetch = options.fetch ?? fetch;
  const base = (options.baseUrl ?? ANTHROPIC).replace(/\/+$/, "");
  const contentHost =
    options.contentHostTemplate ??
    ((uuid: string) => `https://${uuid}.frame.claudeusercontent.com`);
  const sessionId = options.sessionId ?? crypto.randomUUID();

  const request = async (
    method: string,
    path: string,
    init: { headers?: Record<string, string>; body?: BodyInit } = {},
  ): Promise<Response> => {
    const headers = new Headers(init.headers);
    headers.set("authorization", `Bearer ${accessToken}`);
    headers.set("anthropic-beta", headers.get("anthropic-beta") ?? "oauth-2025-04-20");
    headers.set("accept", "application/json, application/vnd.ant.frame-refusal+json");
    headers.set("user-agent", USER_AGENT);
    headers.set("x-frame-cp", "go");
    headers.set("x-frame-surface", "code");
    headers.set("x-frame-platform", "cli");
    headers.set("x-frame-client-version", CLIENT_VERSION);
    headers.set("x-frame-session-id", sessionId);
    headers.set("x-frame-claude-code-session-id", sessionId);
    // Redirects are never followed so the OAuth token cannot leak to another host.
    const response = await doFetch(`${base}${path}`, {
      method,
      headers,
      ...(init.body !== undefined && { body: init.body }),
      redirect: "manual",
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (response.status >= 300 && response.status < 400) {
      throw new Error(
        `Claude artifact API returned unexpected redirect (${response.status}) on ${path}`,
      );
    }
    return response;
  };

  const requestJson = async (
    method: string,
    path: string,
    init: { headers?: Record<string, string>; body?: BodyInit } = {},
  ): Promise<JsonObject> => {
    const response = await request(method, path, init);
    if (!response.ok) {
      throw new Error(
        `Claude artifact API answered ${response.status} on ${method} ${path}: ${await readErrorBody(response)}`,
      );
    }
    const text = await response.text();
    return text.trim() === "" ? { ok: true } : parseJsonObject(text);
  };

  const fetchContentBytes = async (
    uuid: string,
    version: string,
    assetToken: string,
    requestedPath?: string,
  ): Promise<{ path: string; contentType: string; bytes: Uint8Array }> => {
    const host = contentHost(uuid).replace(/\/+$/, "");
    const verSeg = encodeURIComponent(version);
    const tokenQuery = `?__frame_t=${encodeURIComponent(assetToken)}`;
    const clean =
      requestedPath !== undefined ? normalizeArtifactFilePath(requestedPath) : "index.html";
    const candidates =
      requestedPath !== undefined
        ? [
            `/_f/${verSeg}/_src/${encodeSegments(clean)}${tokenQuery}`,
            `/_f/${verSeg}/${encodeSegments(clean)}${tokenQuery}`,
          ]
        : [`/_f/${verSeg}/_src/index.html${tokenQuery}`, `/_f/${verSeg}/${tokenQuery}`];
    let lastStatus = 0;
    for (const candidate of candidates) {
      // Never send the OAuth bearer token to claudeusercontent.com; assetToken authenticates it.
      const response = await doFetch(`${host}${candidate}`, {
        method: "GET",
        headers: { "user-agent": USER_AGENT },
        redirect: "manual",
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      lastStatus = response.status;
      if (response.ok) {
        return {
          path: clean,
          contentType: response.headers.get("content-type") ?? guessArtifactContentType(clean),
          bytes: new Uint8Array(await response.arrayBuffer()),
        };
      }
      if (response.status !== 404) {
        throw new Error(
          `Could not fetch artifact content (${response.status}): ${await readErrorBody(response)}`,
        );
      }
    }
    throw new Error(`Artifact file "${clean}" was not found (HTTP ${lastStatus}).`);
  };

  const fetchFilesManifest = async (
    uuid: string,
    version: string,
    assetToken: string,
  ): Promise<Record<string, string>> => {
    const host = contentHost(uuid).replace(/\/+$/, "");
    const verSeg = encodeURIComponent(version);
    const tokenQuery = `?__frame_t=${encodeURIComponent(assetToken)}`;
    try {
      const response = await doFetch(`${host}/_f/${verSeg}/_files.json${tokenQuery}`, {
        method: "GET",
        headers: { "user-agent": USER_AGENT },
        redirect: "manual",
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      if (!response.ok) {
        return {};
      }
      const parsed = tryParseJsonObject(await response.text());
      if (parsed === undefined) {
        return {};
      }
      const hashes = extractFileHashes(parsed["files"]);
      for (const [key, value] of Object.entries(parsed)) {
        if (isJsonObject(value) && typeof value["sha256"] === "string" && value["sha256"] !== "") {
          hashes[key] = value["sha256"];
        }
      }
      return hashes;
    } catch {
      return {};
    }
  };

  const deployWithRetry = async (payload: JsonObject): Promise<JsonObject> => {
    const attemptId = crypto.randomUUID();
    const encoded = JSON.stringify(payload);
    const send = (resend: boolean) =>
      request(
        "POST",
        `/api/frame/deploy/direct?attempt_id=${encodeURIComponent(attemptId)}${resend ? "&resend=1" : ""}`,
        {
          headers: { "content-type": "application/json" },
          body: encoded,
        },
      );
    let response: Response;
    try {
      response = await send(false);
      if (response.status >= 500) {
        response = await send(true);
      }
    } catch {
      response = await send(true);
    }
    if (!response.ok) {
      throw new Error(
        `Claude artifact API answered ${response.status} on POST /api/frame/deploy/direct: ${await readErrorBody(response)}`,
      );
    }
    const text = await response.text();
    return text.trim() === "" ? { ok: true } : parseJsonObject(text);
  };

  try {
    switch (call.action) {
      case "list": {
        const limit = Math.max(1, Math.min(call.limit ?? 25, 100));
        const scope = call.scope ?? (call.search !== undefined ? "all" : "mine");
        const rels: Array<"mine" | "shared"> = scope === "all" ? ["mine", "shared"] : [scope];
        const items: Array<JsonObject> = [];
        let nextPageToken: string | undefined;

        for (const rel of rels) {
          const qs = new URLSearchParams({
            rel,
            kind: "page,document",
            sort: "last_viewed",
            limit: String(call.search !== undefined ? 100 : limit),
          });
          if (call.pageToken !== undefined && call.pageToken.trim() !== "") {
            qs.set("page_token", call.pageToken.trim());
          }
          const resp = await request("GET", `/api/frame/artifacts?${qs.toString()}`);
          if (resp.ok) {
            const body = parseJsonObject(await resp.text());
            const rows = Array.isArray(body["artifacts"])
              ? body["artifacts"]
              : Array.isArray(body["frames"])
                ? body["frames"]
                : [];
            for (const row of rows) {
              const normalized = normalizeArtifactRow(row, rel);
              if (normalized !== undefined) {
                items.push(normalized);
              }
            }
            if (typeof body["next_page_token"] === "string" && body["next_page_token"] !== "") {
              nextPageToken = body["next_page_token"];
            }
          } else if (resp.status === 404 && rel === "mine") {
            const fallback = await requestJson("GET", `/api/frame/frames?limit=${limit}`);
            const rows = Array.isArray(fallback["frames"]) ? fallback["frames"] : [];
            for (const row of rows) {
              const normalized = normalizeArtifactRow(row, "mine");
              if (normalized !== undefined) {
                items.push(normalized);
              }
            }
          } else {
            throw new Error(
              `Claude artifact list failed (${resp.status}): ${await readErrorBody(resp)}`,
            );
          }
        }

        const search = call.search?.trim();
        let filtered = items;
        if (search !== undefined && search !== "") {
          const words = search.toLowerCase().split(/\s+/).filter(Boolean);
          filtered = items.filter((item) => {
            const hay =
              `${String(item["title"] ?? "")} ${String(item["description"] ?? "")}`.toLowerCase();
            return words.every((word) => hay.includes(word));
          });
          const searchResp = await request("POST", "/api/frame/artifacts/search", {
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ q: search, own_only: scope === "mine" }),
          }).catch(() => undefined);
          if (searchResp?.ok === true) {
            const searchBody = tryParseJsonObject(await searchResp.text());
            const matches = Array.isArray(searchBody?.["artifacts"])
              ? searchBody["artifacts"]
              : Array.isArray(searchBody?.["results"])
                ? searchBody["results"]
                : [];
            const seen = new Set(filtered.map((item) => String(item["id"] ?? "")));
            for (const row of matches) {
              const normalized = normalizeArtifactRow(row);
              const id = String(normalized?.["id"] ?? "");
              if (normalized !== undefined && (id === "" || !seen.has(id))) {
                seen.add(id);
                filtered.push(normalized);
              }
            }
          }
        }

        return {
          ok: true,
          data: {
            scope,
            artifacts: filtered.slice(0, limit),
            ...(nextPageToken !== undefined && { next_page_token: nextPageToken }),
          },
        };
      }

      case "list_files": {
        const uuid = parseClaudeArtifactId(call.url);
        const boot = await requestJson(
          "GET",
          `/api/frame/${uuid}?via=model_read&bk=probe&shared_with=names`,
        );
        const version =
          readVersion(boot["ver"]) ??
          readVersion(boot["version"]) ??
          (isJsonObject(boot["perm"]) ? readVersion(boot["perm"]["version"]) : undefined);
        const assetToken =
          typeof boot["assetToken"] === "string"
            ? boot["assetToken"]
            : typeof boot["asset_token"] === "string"
              ? boot["asset_token"]
              : undefined;
        let fileHashes = extractFileHashes(boot["files"]);
        if (
          version !== undefined &&
          assetToken !== undefined &&
          Object.keys(fileHashes).length === 0
        ) {
          fileHashes = {
            ...(await fetchFilesManifest(uuid, version, assetToken)),
            ...fileHashes,
          };
        }
        return {
          ok: true,
          data: {
            artifact_id: uuid,
            url: claudeArtifactUrl(uuid),
            ...(boot["title"] !== undefined && { title: boot["title"] }),
            ...(version !== undefined && { version }),
            ...(boot["perm"] !== undefined && { perm: boot["perm"] }),
            files: boot["files"] ?? [],
            file_hashes: fileHashes,
          },
        };
      }

      case "read": {
        const uuid = parseClaudeArtifactId(call.url);
        const boot = await requestJson("GET", `/api/frame/${uuid}?via=model_read&readback=1`);
        const runtime = await requestJson("GET", `/api/frame/read/${uuid}`).catch(() => undefined);
        const version =
          readVersion(boot["ver"]) ??
          readVersion(boot["version"]) ??
          (isJsonObject(boot["perm"]) ? readVersion(boot["perm"]["version"]) : undefined);
        const assetToken =
          typeof boot["assetToken"] === "string"
            ? boot["assetToken"]
            : typeof boot["asset_token"] === "string"
              ? boot["asset_token"]
              : undefined;
        let file: { path: string; contentType: string; bytes: Uint8Array } | undefined;
        if (version !== undefined && assetToken !== undefined) {
          file = await fetchContentBytes(uuid, version, assetToken, call.path);
        } else if (call.path === undefined && typeof runtime?.["html"] === "string") {
          file = {
            path: "index.html",
            contentType: "text/html",
            bytes: new TextEncoder().encode(runtime["html"]),
          };
        } else if (call.path === undefined && typeof runtime?.["content"] === "string") {
          file = {
            path: "index.html",
            contentType: "text/html",
            bytes: new TextEncoder().encode(runtime["content"]),
          };
        }
        const fileHashes = extractFileHashes(boot["files"]);
        if (file !== undefined) {
          fileHashes[file.path] = await sha256Hex(file.bytes);
        }
        return {
          ok: true,
          data: {
            artifact_id: uuid,
            url: claudeArtifactUrl(uuid),
            ...(boot["title"] !== undefined && { title: boot["title"] }),
            ...(version !== undefined && { version }),
            ...(boot["perm"] !== undefined && { perm: boot["perm"] }),
            files: boot["files"] ?? [],
            file_hashes: fileHashes,
            ...(runtime?.["capabilities"] !== undefined && {
              capabilities: runtime["capabilities"],
            }),
            ...(runtime?.["contract"] !== undefined && {
              contract: runtime["contract"],
            }),
          },
          ...(file !== undefined && { file }),
        };
      }

      case "publish": {
        const existingUuid = call.url !== undefined ? parseClaudeArtifactId(call.url) : undefined;
        const typeUuid =
          call.typeUrl !== undefined ? parseClaudeArtifactId(call.typeUrl) : undefined;
        const extraFiles = call.files ?? [];
        const hasDeletions = extraFiles.some((item) => "delete" in item && item.delete);
        if (hasDeletions && existingUuid === undefined) {
          return {
            ok: false,
            error:
              "A null/delete entry in files removes a file from an existing artifact; a first publish has nothing to remove.",
          };
        }

        if (typeUuid !== undefined) {
          if (existingUuid !== undefined) {
            return {
              ok: false,
              error: "type_url always creates a new artifact; omit url when creating from a type.",
            };
          }
          const created = await requestJson(
            "POST",
            `/api/frame/types/${typeUuid}/create?idempotency_key=${encodeURIComponent(crypto.randomUUID())}`,
            {
              headers: { "content-type": "application/json" },
              body: JSON.stringify({
                target_type_version: null,
                ...(call.title !== undefined &&
                  call.title.trim() !== "" && { title: call.title.trim() }),
                entrypoint: "mcp",
              }),
            },
          );
          const rawCreatedId = created["slug"] ?? created["id"];
          const createdId =
            typeof rawCreatedId === "string" && UUID_RE.test(rawCreatedId)
              ? rawCreatedId.toLowerCase()
              : undefined;
          let finalDeploy = created;
          if (createdId !== undefined && (call.content !== undefined || extraFiles.length > 0)) {
            const patchManifest = Object.fromEntries([
              ...(call.content !== undefined
                ? [["index.html", { content: call.content, contentType: "text/html" }] as const]
                : []),
              ...extraFiles.map((item) => {
                const cleanPath = normalizeArtifactFilePath(item.path);
                return "delete" in item
                  ? ([cleanPath, null] as const)
                  : ([
                      cleanPath,
                      {
                        content: item.content,
                        contentType: guessArtifactContentType(cleanPath, item.contentType),
                      },
                    ] as const);
              }),
            ]);
            finalDeploy = await deployWithRetry({
              slug: createdId,
              title: call.title?.trim() || "Untitled artifact",
              publish_context: "print",
              template: "plain",
              entrypoint: "mcp",
              manifest: patchManifest,
              mode: "patch",
            });
          }
          let pinned: boolean | undefined;
          let pinError: string | undefined;
          if (call.pin === true && createdId !== undefined) {
            try {
              await requestJson("POST", `/api/frame/favorite/${createdId}`, {
                headers: { "content-type": "application/x-www-form-urlencoded" },
                body: "",
              });
              pinned = true;
            } catch (error) {
              pinned = false;
              pinError = formatError(error);
            }
          }
          const createdVersion = readVersion(finalDeploy["ver"]) ?? readVersion(created["ver"]);
          return {
            ok: true,
            data: {
              ...created,
              ...finalDeploy,
              ...(createdId !== undefined && {
                artifact_id: createdId,
                url: claudeArtifactUrl(createdId),
              }),
              ...(createdVersion !== undefined && { version: createdVersion }),
              type_url: claudeArtifactTypeUrl(typeUuid),
              updated: false,
              ...(pinned !== undefined && { pinned }),
              ...(pinError !== undefined && { pin_error: pinError }),
            },
          };
        }

        const hasIndexInFiles = extraFiles.some(
          (item) => !("delete" in item) && normalizeArtifactFilePath(item.path) === "index.html",
        );
        if (call.content === undefined && !hasIndexInFiles && existingUuid === undefined) {
          return {
            ok: false,
            error:
              "Provide content, file_path, type_url, or files containing index.html to publish a Claude artifact.",
          };
        }
        if (call.content === undefined && extraFiles.length === 0) {
          return {
            ok: false,
            error: "Provide content, file_path, or files to update a Claude artifact.",
          };
        }

        if (existingUuid !== undefined && call.force !== true && call.baseVersion !== undefined) {
          const live = await requestJson(
            "GET",
            `/api/frame/${existingUuid}?via=model_read&bk=probe`,
          );
          const liveVersion =
            readVersion(live["ver"]) ??
            readVersion(live["version"]) ??
            (isJsonObject(live["perm"]) ? readVersion(live["perm"]["version"]) : undefined);
          if (liveVersion !== undefined && liveVersion !== String(call.baseVersion)) {
            return {
              ok: false,
              error: `Version conflict on ${claudeArtifactUrl(existingUuid)}: live version is ${liveVersion}, but base_version was ${call.baseVersion}. Read the latest artifact first, merge changes, and publish with the updated base_version (or pass force: true to overwrite).`,
            };
          }
        }

        let contract = call.contract?.trim();
        if (call.capabilities !== undefined && (contract === undefined || contract === "")) {
          const latest = await requestJson("GET", "/api/frame/contract/latest");
          if (typeof latest["version"] === "string" && latest["version"] !== "") {
            contract = latest["version"];
          }
        }

        let slug = existingUuid;
        if (slug === undefined) {
          const prepared = await requestJson("POST", "/api/frame/deploy/prepare", {
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ entrypoint: "mcp" }),
          });
          const preparedSlug = prepared["slug"] ?? prepared["id"];
          if (typeof preparedSlug === "string" && UUID_RE.test(preparedSlug)) {
            slug = preparedSlug.toLowerCase();
          }
        }

        const primaryHtml =
          call.content ??
          extraFiles.find(
            (item): item is Extract<ClaudeArtifactPublishFile, { content: string }> =>
              !("delete" in item) && normalizeArtifactFilePath(item.path) === "index.html",
          )?.content ??
          "";
        const title = call.title?.trim() || extractTitle(primaryHtml) || "Untitled artifact";

        const manifest =
          extraFiles.length > 0
            ? Object.fromEntries([
                ...(call.content !== undefined
                  ? [["index.html", { content: call.content, contentType: "text/html" }] as const]
                  : []),
                ...extraFiles.map((item) => {
                  const cleanPath = normalizeArtifactFilePath(item.path);
                  return "delete" in item
                    ? ([cleanPath, null] as const)
                    : ([
                        cleanPath,
                        {
                          content: item.content,
                          contentType: guessArtifactContentType(cleanPath, item.contentType),
                        },
                      ] as const);
                }),
              ])
            : undefined;

        const payload: JsonObject = {
          title,
          publish_context: "print",
          template: "plain",
          entrypoint: "mcp",
          ...(call.description !== undefined && { description: call.description }),
          ...(call.icon !== undefined && { icon: call.icon }),
          ...(call.label !== undefined && { label: call.label }),
          ...(contract !== undefined && contract !== "" && { contract }),
          ...(call.capabilities !== undefined && { capabilities: call.capabilities }),
          ...(slug !== undefined && { slug }),
          ...(call.baseVersion !== undefined && { baseVersion: call.baseVersion }),
          ...(call.force === true && { force: true }),
          ...(manifest !== undefined
            ? { manifest, mode: existingUuid !== undefined ? "patch" : "replace" }
            : { content: call.content ?? "" }),
        };

        const deployed = await deployWithRetry(payload);
        const rawOutId = deployed["slug"] ?? deployed["id"] ?? slug;
        const outId =
          typeof rawOutId === "string" && UUID_RE.test(rawOutId)
            ? rawOutId.toLowerCase()
            : undefined;
        let pinned: boolean | undefined;
        let pinError: string | undefined;
        if (call.pin === true && outId !== undefined) {
          try {
            await requestJson("POST", `/api/frame/favorite/${outId}`, {
              headers: { "content-type": "application/x-www-form-urlencoded" },
              body: "",
            });
            pinned = true;
          } catch (error) {
            pinned = false;
            pinError = formatError(error);
          }
        }
        const deployedVersion = readVersion(deployed["ver"]) ?? readVersion(deployed["version"]);
        return {
          ok: true,
          data: {
            ...deployed,
            ...(outId !== undefined && {
              artifact_id: outId,
              url: claudeArtifactUrl(outId),
            }),
            ...(deployedVersion !== undefined && { version: deployedVersion }),
            updated: existingUuid !== undefined,
            ...(pinned !== undefined && { pinned }),
            ...(pinError !== undefined && { pin_error: pinError }),
          },
        };
      }

      case "pin":
      case "unpin": {
        const uuid = parseClaudeArtifactId(call.url);
        if (call.action === "pin") {
          await requestJson("POST", `/api/frame/favorite/${uuid}`, {
            headers: { "content-type": "application/x-www-form-urlencoded" },
            body: "",
          });
        } else {
          await requestJson("DELETE", `/api/frame/favorite/${uuid}`);
        }
        return {
          ok: true,
          data: {
            artifact_id: uuid,
            url: claudeArtifactUrl(uuid),
            pinned: call.action === "pin",
          },
        };
      }

      case "delete": {
        const uuid = parseClaudeArtifactId(call.url);
        await requestJson("DELETE", `/api/frame/${uuid}`);
        const check = await request("GET", `/api/frame/${uuid}`);
        if (check.status !== 404) {
          return {
            ok: false,
            error: `Delete was accepted for ${claudeArtifactUrl(uuid)}, but follow-up check answered HTTP ${check.status} instead of 404.`,
          };
        }
        return {
          ok: true,
          data: { deleted: true, artifact_id: uuid, url: claudeArtifactUrl(uuid) },
        };
      }

      case "contract": {
        const version = call.version?.trim() || "latest";
        if (!CONTRACT_RE.test(version)) {
          return {
            ok: false,
            error: `Invalid contract version "${version}"; use "latest" or a semver such as "0.2.99".`,
          };
        }
        const meta = await requestJson("GET", `/api/frame/contract/${version}`);
        const resolved = typeof meta["version"] === "string" ? meta["version"] : version;
        const capability = call.capability?.trim();
        if (capability !== undefined && capability !== "") {
          if (!CAPABILITY_RE.test(capability)) {
            return { ok: false, error: `Invalid capability name "${capability}".` };
          }
          const defsResp = await request(
            "GET",
            `/api/frame/contract/${resolved}/${capability}.d.ts`,
          );
          if (!defsResp.ok) {
            throw new Error(
              `Contract ${resolved} has no capability "${capability}" (HTTP ${defsResp.status}): ${await readErrorBody(defsResp)}`,
            );
          }
          return {
            ok: true,
            data: { version: resolved, capability, definitions: await defsResp.text() },
          };
        }
        const promptResp = await request("GET", `/api/frame/contract/${resolved}/prompt`);
        if (!promptResp.ok) {
          throw new Error(
            `Could not read contract ${resolved} prompt (HTTP ${promptResp.status}): ${await readErrorBody(promptResp)}`,
          );
        }
        return {
          ok: true,
          data: {
            version: resolved,
            ...(meta["capabilities"] !== undefined && { capabilities: meta["capabilities"] }),
            prompt: await promptResp.text(),
          },
        };
      }

      case "connectors": {
        const body = await requestJson("GET", "/v1/mcp_servers?limit=1000", {
          headers: {
            "anthropic-beta": "mcp-servers-2025-12-04",
            "anthropic-version": "2023-06-01",
          },
        });
        const rows = Array.isArray(body["data"]) ? body["data"] : [];
        const connectors = rows.flatMap((row) => {
          if (!isJsonObject(row)) {
            return [];
          }
          const displayName =
            typeof row["display_name"] === "string"
              ? row["display_name"]
              : typeof row["name"] === "string"
                ? row["name"]
                : undefined;
          const url = typeof row["url"] === "string" ? row["url"] : undefined;
          return displayName !== undefined || url !== undefined
            ? [
                {
                  ...(displayName !== undefined && { displayName }),
                  ...(url !== undefined && { url }),
                },
              ]
            : [];
        });
        return { ok: true, data: { connectors } };
      }

      case "list_types": {
        const body = await requestJson("GET", "/api/frame/types");
        const rawTypes = Array.isArray(body["types"])
          ? body["types"]
          : Array.isArray(body["artifact_types"])
            ? body["artifact_types"]
            : [];
        let types = rawTypes.flatMap((row) => {
          const normalized = normalizeTypeRow(row);
          return normalized !== undefined ? [normalized] : [];
        });
        const query = call.typeQuery?.trim().toLowerCase();
        if (query !== undefined && query !== "") {
          const words = query.split(/\s+/).filter(Boolean);
          types = types.filter((item) => {
            const hay =
              `${String(item["title"] ?? "")} ${String(item["description"] ?? "")}`.toLowerCase();
            return words.every((word) => hay.includes(word));
          });
        }
        return { ok: true, data: { artifact_types: types } };
      }

      case "describe_type": {
        const typeUuid = parseClaudeArtifactId(call.typeUrl);
        const body = await requestJson("GET", `/api/frame/types/${typeUuid}`);
        return {
          ok: true,
          data: {
            artifact_type: {
              ...body,
              id: typeUuid,
              type_url: claudeArtifactTypeUrl(typeUuid),
            },
          },
        };
      }

      case "quickstart": {
        const body = await requestJson("GET", "/api/frame/types?scopes=anthropic");
        const rawTypes = Array.isArray(body["types"])
          ? body["types"]
          : Array.isArray(body["artifact_types"])
            ? body["artifact_types"]
            : [];
        const types = rawTypes.flatMap((row) => {
          const normalized = normalizeTypeRow(row);
          return normalized !== undefined ? [normalized] : [];
        });
        const keywords: Record<ClaudeArtifactQuickstartIntent, ReadonlyArray<string>> = {
          document: ["doc", "document", "memo", "note", "spec", "report", "write"],
          slides: ["slide", "deck", "presentation"],
          design: ["design", "canvas", "system", "brand", "ui", "prototype"],
          other: [],
        };
        const terms = keywords[call.intent];
        const matching =
          terms.length === 0
            ? types
            : types.filter((item) => {
                const hay =
                  `${String(item["title"] ?? "")} ${String(item["description"] ?? "")}`.toLowerCase();
                return terms.some((term) => hay.includes(term));
              });
        return {
          ok: true,
          data: {
            intent: call.intent,
            matching_types: matching,
            artifact_types: types,
          },
        };
      }

      case "db": {
        const uuid = parseClaudeArtifactId(call.url);
        const buildDbArgs = (): JsonObject | { error: string } => {
          switch (call.op) {
            case "list": {
              const col = call.collection?.trim() ?? "";
              if (col === "") {
                return { error: "collection is required for db op 'list'." };
              }
              return { collection: col, ...(call.query ?? {}) };
            }
            case "get":
              return { path: normalizeDbPath(call.collection, call.docId) };
            case "query": {
              const col = call.collection?.trim() ?? "";
              if (col === "") {
                return { error: "collection is required for db op 'query'." };
              }
              return { collection: col, ...(call.query ?? {}) };
            }
            case "set":
              if (call.data === undefined) {
                return { error: "data is required for db op 'set'." };
              }
              return {
                path: normalizeDbPath(call.collection, call.docId),
                data: call.data,
                replace: call.replace ?? true,
                ...(call.ifVersion !== undefined && { ifVersion: call.ifVersion }),
              };
            case "update":
              if (call.data === undefined) {
                return { error: "data is required for db op 'update'." };
              }
              return {
                path: normalizeDbPath(call.collection, call.docId),
                data: call.data,
                ...(call.ifVersion !== undefined && { ifVersion: call.ifVersion }),
              };
            case "delete":
              return {
                path: normalizeDbPath(call.collection, call.docId),
                ...(call.ifVersion !== undefined && { ifVersion: call.ifVersion }),
              };
            case "batch": {
              const writes = call.writes ?? [];
              if (writes.length === 0) {
                return { error: "writes must be a non-empty array for db op 'batch'." };
              }
              return {
                ops: writes.map((write) => {
                  const path = normalizeDbPath(write.collection, write.docId);
                  if (write.op === "delete") {
                    return {
                      op: "delete",
                      path,
                      ...(write.ifVersion !== undefined && { ifVersion: write.ifVersion }),
                    };
                  }
                  if (write.data === undefined) {
                    throw new Error(`write for ${path} (${write.op}) requires data.`);
                  }
                  return {
                    op: write.op,
                    path,
                    data: write.data,
                    ...(write.op === "set" && { replace: write.replace ?? true }),
                    ...(write.ifVersion !== undefined && { ifVersion: write.ifVersion }),
                  };
                }),
              };
            }
          }
        };
        const built = buildDbArgs();
        if (
          "error" in built &&
          typeof built.error === "string" &&
          Object.keys(built).length === 1
        ) {
          return { ok: false, error: built.error };
        }
        const args = built;
        const isWrite =
          call.op === "set" || call.op === "update" || call.op === "delete" || call.op === "batch";
        const body = {
          slug: uuid,
          verb: call.op,
          args,
          ...(isWrite && { entrypoint: "mcp" }),
        };
        const result = await requestJson("POST", "/api/frame/db/agent", {
          headers: { "content-type": "application/json" },
          body: JSON.stringify(body),
        });
        return {
          ok: true,
          data: { artifact_id: uuid, url: claudeArtifactUrl(uuid), ...result },
        };
      }

      case "comments": {
        const uuid = parseClaudeArtifactId(call.url);
        if (call.op === "list") {
          const result = await requestJson("GET", `/api/frame/comments/${uuid}?names=1`);
          return {
            ok: true,
            data: { artifact_id: uuid, url: claudeArtifactUrl(uuid), ...result },
          };
        }
        const threadId = call.threadId?.trim().toLowerCase() ?? "";
        if (!UUID_RE.test(threadId)) {
          return {
            ok: false,
            error: `thread_id must be a UUID from comments list, got "${call.threadId ?? ""}".`,
          };
        }
        if (call.op === "reply") {
          const text = call.text?.trim() ?? "";
          if (text === "") {
            return { ok: false, error: "text is required to reply to a comment thread." };
          }
          const result = await requestJson("POST", `/api/frame/comments/${uuid}/${threadId}`, {
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ id: crypto.randomUUID(), text }),
          });
          return {
            ok: true,
            data: {
              artifact_id: uuid,
              url: claudeArtifactUrl(uuid),
              thread_id: threadId,
              ...result,
            },
          };
        }
        const resolved = call.op === "resolve";
        const result = await requestJson(
          "POST",
          `/api/frame/comments/${uuid}/${threadId}/session-resolve`,
          {
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ resolved }),
          },
        );
        return {
          ok: true,
          data: {
            artifact_id: uuid,
            url: claudeArtifactUrl(uuid),
            thread_id: threadId,
            resolved,
            ...result,
          },
        };
      }
    }
  } catch (error) {
    return { ok: false, error: formatError(error) };
  }
}
