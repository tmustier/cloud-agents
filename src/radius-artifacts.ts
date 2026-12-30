import type { JsonObject } from "@earendil-works/pi-durable";
import { formatError, isJsonObject, parseJsonObject, tryParseJsonObject } from "./parse.ts";

// Described in https://radius.pi.dev/v1/openapi.json under Artifacts.
const RADIUS = "https://radius.pi.dev/v1";
// agent-default (not a user rule): 2026-12-30 — multi-file artifact uploads can take longer than usage checks.
const TIMEOUT_MS = 60_000;

export type RadiusVisibility = "private" | "organization" | "public";
export type RadiusArtifactView = "active" | "expired" | "all";

export type RadiusArtifactFileInput = {
  path: string;
  bytes: Uint8Array;
  contentType?: string;
};

export type RadiusArtifactCall =
  | {
      action: "list";
      view?: RadiusArtifactView;
      sort?: string;
      q?: string;
      visibility?: RadiusVisibility;
      createdBy?: string;
      cursor?: string;
    }
  | { action: "summary" }
  | { action: "read"; slug: string; version?: number; path?: string; includeContent?: boolean }
  | {
      action: "publish";
      slug?: string;
      title?: string;
      note?: string;
      visibility?: RadiusVisibility;
      ttlSeconds?: number;
      fresh?: boolean;
      file?: { bytes: Uint8Array; contentType?: string; name?: string };
      files?: ReadonlyArray<RadiusArtifactFileInput>;
      deletePaths?: ReadonlyArray<string>;
    }
  | { action: "visibility"; slug: string; visibility: RadiusVisibility }
  | { action: "ttl"; slug: string; ttlSeconds: number }
  | { action: "delete"; slug: string }
  | {
      action: "org_policy";
      defaultVisibility?: RadiusVisibility;
      defaultTtlSeconds?: number;
      maxTtlSeconds?: number;
    };

export type RadiusArtifactResult =
  | {
      ok: true;
      data: JsonObject;
      file?: { path: string; contentType: string; bytes: Uint8Array };
    }
  | { ok: false; error: string };

const SLUG_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/;

const DIRECT_MIME_BY_EXT: ReadonlyMap<string, string> = new Map([
  ["html", "text/html"],
  ["htm", "text/html"],
  ["md", "text/markdown"],
  ["markdown", "text/markdown"],
  ["mmd", "text/vnd.mermaid"],
  ["mermaid", "text/vnd.mermaid"],
  ["csv", "text/csv"],
  ["json", "application/vnd.radius-artifact+json"],
  ["jsonl", "application/x-ndjson"],
  ["ndjson", "application/x-ndjson"],
  ["cast", "application/x-asciicast"],
]);

const FILE_MIME_BY_EXT: ReadonlyMap<string, string> = new Map([
  ...DIRECT_MIME_BY_EXT,
  ["css", "text/css"],
  ["js", "text/javascript"],
  ["mjs", "text/javascript"],
  ["svg", "image/svg+xml"],
  ["png", "image/png"],
  ["jpg", "image/jpeg"],
  ["jpeg", "image/jpeg"],
  ["webp", "image/webp"],
  ["gif", "image/gif"],
  ["pdf", "application/pdf"],
  ["txt", "text/plain; charset=utf-8"],
  ["woff2", "font/woff2"],
]);

export function radiusDirectContentType(
  explicit: string | undefined,
  fileName: string | undefined,
  bytes: Uint8Array,
): string {
  if (explicit !== undefined && explicit.trim() !== "") {
    return explicit.trim();
  }
  const ext = fileName?.split(".").at(-1)?.toLowerCase();
  const byExt = ext !== undefined ? DIRECT_MIME_BY_EXT.get(ext) : undefined;
  if (byExt !== undefined) {
    return byExt;
  }
  const head = new TextDecoder().decode(bytes.subarray(0, 256)).trimStart().toLowerCase();
  if (head.startsWith("<!doctype html") || head.startsWith("<html")) {
    return "text/html";
  }
  if (head.startsWith("{") || head.startsWith("[")) {
    return "application/vnd.radius-artifact+json";
  }
  return "text/markdown";
}

export function radiusFileContentType(explicit: string | undefined, path: string): string {
  if (explicit !== undefined && explicit.trim() !== "") {
    return explicit.trim();
  }
  const ext = path.split(".").at(-1)?.toLowerCase();
  return (ext !== undefined ? FILE_MIME_BY_EXT.get(ext) : undefined) ?? "application/octet-stream";
}

export function normalizeRadiusPath(raw: string): string {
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

export function parseRadiusSlug(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed === "") {
    throw new Error("Radius artifact slug is required.");
  }
  const fromUrl = /^https?:\/\/[^/]+\/(?:a|artifacts?)\/([^/?#]+)/i.exec(trimmed)?.[1];
  const slug = fromUrl !== undefined ? decodeURIComponent(fromUrl) : trimmed;
  if (!SLUG_RE.test(slug)) {
    throw new Error(`Invalid Radius artifact slug "${raw}".`);
  }
  return slug;
}

function encodePathSegments(path: string): string {
  return normalizeRadiusPath(path)
    .split("/")
    .map((segment) => encodeURIComponent(segment))
    .join("/");
}

function queryString(params: Record<string, string | number | boolean | undefined>): string {
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== "") {
      query.set(key, String(value));
    }
  }
  const text = query.toString();
  return text === "" ? "" : `?${text}`;
}

async function readErrorBody(response: Response): Promise<string> {
  const text = await response.text().catch(() => "");
  const parsed = tryParseJsonObject(text);
  if (parsed !== undefined) {
    const err = parsed["error"];
    if (typeof err === "string" && err !== "") {
      return err;
    }
    if (isJsonObject(err) && typeof err["message"] === "string") {
      return err["message"];
    }
    if (typeof parsed["message"] === "string" && parsed["message"] !== "") {
      return parsed["message"];
    }
  }
  return text.trim().slice(0, 300) || `HTTP ${response.status}`;
}

export async function runRadiusArtifact(
  token: string,
  call: RadiusArtifactCall,
  options: { fetch?: typeof fetch; baseUrl?: string } = {},
): Promise<RadiusArtifactResult> {
  const doFetch = options.fetch ?? fetch;
  const base = (options.baseUrl ?? RADIUS).replace(/\/+$/, "");

  const request = async (
    method: string,
    path: string,
    init: { headers?: Record<string, string>; body?: BodyInit } = {},
  ): Promise<Response> => {
    const headers = new Headers(init.headers);
    headers.set("authorization", `Bearer ${token}`);
    if (!headers.has("accept")) {
      headers.set("accept", "application/json");
    }
    // Redirects are never followed so the bearer token cannot leak to another host.
    const response = await doFetch(`${base}${path}`, {
      method,
      headers,
      ...(init.body !== undefined && { body: init.body }),
      redirect: "manual",
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (response.status >= 300 && response.status < 400) {
      throw new Error(`Radius returned unexpected redirect (${response.status}) on ${path}`);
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
        `Radius answered ${response.status} on ${method} ${path}: ${await readErrorBody(response)}`,
      );
    }
    const text = await response.text();
    return text.trim() === "" ? { ok: true } : parseJsonObject(text);
  };

  try {
    const context = await requestJson("GET", "/context");
    const org = isJsonObject(context["organization"]) ? context["organization"]["id"] : undefined;
    if (typeof org !== "string" || org === "") {
      return { ok: false, error: "Radius /v1/context did not return an organization id." };
    }
    const orgPrefix = `/organizations/${encodeURIComponent(org)}`;

    switch (call.action) {
      case "list": {
        const qs = queryString({
          view: call.view,
          sort: call.sort,
          q: call.q,
          visibility: call.visibility,
          created_by: call.createdBy,
          cursor: call.cursor,
        });
        const data = await requestJson("GET", `${orgPrefix}/artifacts${qs}`);
        return { ok: true, data: { organization_id: org, ...data } };
      }

      case "summary": {
        const [summary, settings] = await Promise.all([
          requestJson("GET", `${orgPrefix}/artifacts/summary`),
          requestJson("GET", `${orgPrefix}/settings`).catch(() => undefined),
        ]);
        return {
          ok: true,
          data: {
            organization_id: org,
            ...summary,
            ...(settings !== undefined && { settings }),
          },
        };
      }

      case "read": {
        const slug = parseRadiusSlug(call.slug);
        const meta = await requestJson("GET", `${orgPrefix}/artifacts/${encodeURIComponent(slug)}`);
        const artifact = isJsonObject(meta["artifact"]) ? meta["artifact"] : undefined;
        const latestVersion =
          typeof artifact?.["latest_version"] === "number" ? artifact["latest_version"] : undefined;
        const targetVersion = call.version ?? latestVersion;
        let revision: JsonObject | undefined;
        if (targetVersion !== undefined && targetVersion > 0) {
          revision = await requestJson(
            "GET",
            `${orgPrefix}/artifacts/${encodeURIComponent(slug)}/versions/${targetVersion}`,
          );
        }

        let targetPath = call.path !== undefined ? normalizeRadiusPath(call.path) : undefined;
        if (targetPath === undefined && call.includeContent === true && revision !== undefined) {
          const revObj = isJsonObject(revision["version"]) ? revision["version"] : revision;
          const entry = revObj["entrypoint"] ?? revObj["entry_path"];
          if (typeof entry === "string" && entry !== "") {
            targetPath = normalizeRadiusPath(entry);
          } else if (Array.isArray(revObj["files"])) {
            const first = revObj["files"].find(
              (item): item is JsonObject => isJsonObject(item) && typeof item["path"] === "string",
            );
            if (first !== undefined && typeof first["path"] === "string") {
              targetPath = normalizeRadiusPath(first["path"]);
            }
          }
        }

        let file: { path: string; contentType: string; bytes: Uint8Array } | undefined;
        if (targetPath !== undefined) {
          if (targetVersion === undefined || targetVersion <= 0) {
            return {
              ok: false,
              error: `Radius artifact "${slug}" has no published version to read "${targetPath}" from.`,
            };
          }
          const downloadPath = `${orgPrefix}/artifacts/${encodeURIComponent(slug)}/versions/${targetVersion}/files/${encodePathSegments(targetPath)}`;
          const resp = await request("GET", downloadPath, { headers: { accept: "*/*" } });
          if (!resp.ok) {
            throw new Error(
              `Radius answered ${resp.status} downloading ${targetPath}: ${await readErrorBody(resp)}`,
            );
          }
          file = {
            path: targetPath,
            contentType: resp.headers.get("content-type") ?? "application/octet-stream",
            bytes: new Uint8Array(await resp.arrayBuffer()),
          };
        }

        return {
          ok: true,
          data: {
            organization_id: org,
            ...meta,
            ...(revision !== undefined && { revision }),
          },
          ...(file !== undefined && { file }),
        };
      }

      case "publish": {
        const hasMulti =
          (call.files !== undefined && call.files.length > 0) ||
          (call.deletePaths !== undefined && call.deletePaths.length > 0);
        if (hasMulti) {
          let slug = call.slug !== undefined ? parseRadiusSlug(call.slug) : undefined;
          let scratchId: string | undefined;
          if (slug === undefined) {
            const created = await requestJson("POST", `${orgPrefix}/artifacts`, {
              headers: { "content-type": "application/json" },
              body: JSON.stringify({
                ...(call.title !== undefined && { title: call.title }),
                ...(call.visibility !== undefined && { visibility: call.visibility }),
              }),
            });
            const createdArtifact = isJsonObject(created["artifact"])
              ? created["artifact"]
              : undefined;
            const createdId = createdArtifact?.["slug"] ?? createdArtifact?.["id"];
            if (typeof createdId === "string" && createdId !== "") {
              slug = createdId;
            }
            if (typeof created["scratch_id"] === "string" && created["scratch_id"] !== "") {
              scratchId = created["scratch_id"];
            }
            if (slug === undefined) {
              throw new Error(
                "Radius did not return a slug when creating the artifact scratch area.",
              );
            }
          }
          if (scratchId === undefined) {
            const qs = queryString({ fresh: call.fresh === true ? "true" : undefined });
            const opened = await requestJson(
              "POST",
              `${orgPrefix}/artifacts/${encodeURIComponent(slug)}/scratch${qs}`,
            );
            if (typeof opened["scratch_id"] !== "string" || opened["scratch_id"] === "") {
              throw new Error("Radius did not return a scratch_id.");
            }
            scratchId = opened["scratch_id"];
          }
          const uploaded: Array<string> = [];
          for (const item of call.files ?? []) {
            const cleanPath = normalizeRadiusPath(item.path);
            const contentType = radiusFileContentType(item.contentType, cleanPath);
            const uploadPath = `${orgPrefix}/artifacts/${encodeURIComponent(slug)}/scratch/${encodeURIComponent(scratchId)}/files/${encodePathSegments(cleanPath)}`;
            await requestJson("PUT", uploadPath, {
              headers: {
                "content-type": "application/octet-stream",
                "x-pi-content-type": contentType,
              },
              body: item.bytes,
            });
            uploaded.push(cleanPath);
          }
          const deleted: Array<string> = [];
          for (const rawPath of call.deletePaths ?? []) {
            const cleanPath = normalizeRadiusPath(rawPath);
            const deletePath = `${orgPrefix}/artifacts/${encodeURIComponent(slug)}/scratch/${encodeURIComponent(scratchId)}/files/${encodePathSegments(cleanPath)}`;
            await requestJson("DELETE", deletePath);
            deleted.push(cleanPath);
          }
          const commitQs = queryString({ ttl_seconds: call.ttlSeconds });
          const committed = await requestJson(
            "POST",
            `${orgPrefix}/artifacts/${encodeURIComponent(slug)}/scratch/${encodeURIComponent(scratchId)}/commit${commitQs}`,
            {
              headers: { "content-type": "application/json" },
              body: JSON.stringify({ ...(call.note !== undefined && { note: call.note }) }),
            },
          );
          if (call.slug !== undefined && call.visibility !== undefined) {
            await requestJson(
              "PUT",
              `${orgPrefix}/artifacts/${encodeURIComponent(slug)}/visibility`,
              {
                headers: { "content-type": "application/json" },
                body: JSON.stringify({ visibility: call.visibility }),
              },
            );
          }
          return {
            ok: true,
            data: {
              organization_id: org,
              uploaded_files: uploaded,
              ...(deleted.length > 0 && { deleted_files: deleted }),
              ...committed,
            },
          };
        }

        if (call.file === undefined) {
          return {
            ok: false,
            error: "Provide content, file_path, or files to publish a Radius artifact.",
          };
        }
        const contentType = radiusDirectContentType(
          call.file.contentType,
          call.file.name,
          call.file.bytes,
        );
        const qs = queryString({
          title: call.title,
          note: call.note,
          visibility: call.visibility,
          ttl_seconds: call.ttlSeconds,
          fresh: call.fresh === true ? "true" : undefined,
        });
        const endpoint =
          call.slug !== undefined
            ? `${orgPrefix}/artifacts/${encodeURIComponent(parseRadiusSlug(call.slug))}/versions${qs}`
            : `${orgPrefix}/artifacts${qs}`;
        const published = await requestJson("POST", endpoint, {
          headers: { "content-type": contentType },
          body: call.file.bytes,
        });
        return { ok: true, data: { organization_id: org, ...published } };
      }

      case "visibility": {
        const slug = parseRadiusSlug(call.slug);
        const data = await requestJson(
          "PUT",
          `${orgPrefix}/artifacts/${encodeURIComponent(slug)}/visibility`,
          {
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ visibility: call.visibility }),
          },
        );
        return { ok: true, data: { organization_id: org, ...data } };
      }

      case "ttl": {
        const slug = parseRadiusSlug(call.slug);
        const data = await requestJson(
          "PUT",
          `${orgPrefix}/artifacts/${encodeURIComponent(slug)}/ttl`,
          {
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ ttl_seconds: call.ttlSeconds }),
          },
        );
        return { ok: true, data: { organization_id: org, ...data } };
      }

      case "delete": {
        const slug = parseRadiusSlug(call.slug);
        const data = await requestJson(
          "DELETE",
          `${orgPrefix}/artifacts/${encodeURIComponent(slug)}`,
        );
        return { ok: true, data: { organization_id: org, deleted: true, slug, ...data } };
      }

      case "org_policy": {
        if (
          call.defaultVisibility === undefined &&
          call.defaultTtlSeconds === undefined &&
          call.maxTtlSeconds === undefined
        ) {
          const settings = await requestJson("GET", `${orgPrefix}/settings`);
          return { ok: true, data: { organization_id: org, settings } };
        }
        const visibilityPolicy =
          call.defaultVisibility !== undefined
            ? await requestJson("PUT", `${orgPrefix}/artifact-visibility-policy`, {
                headers: { "content-type": "application/json" },
                body: JSON.stringify({ default_visibility: call.defaultVisibility }),
              })
            : undefined;
        const ttlPolicy =
          call.defaultTtlSeconds !== undefined || call.maxTtlSeconds !== undefined
            ? await requestJson("PUT", `${orgPrefix}/artifact-ttl-policy`, {
                headers: { "content-type": "application/json" },
                body: JSON.stringify({
                  ...(call.defaultTtlSeconds !== undefined && {
                    default_ttl_seconds: call.defaultTtlSeconds,
                  }),
                  ...(call.maxTtlSeconds !== undefined && { max_ttl_seconds: call.maxTtlSeconds }),
                }),
              })
            : undefined;
        return {
          ok: true,
          data: {
            organization_id: org,
            ...(visibilityPolicy !== undefined && { visibility_policy: visibilityPolicy }),
            ...(ttlPolicy !== undefined && { ttl_policy: ttlPolicy }),
          },
        };
      }
    }
  } catch (error) {
    return { ok: false, error: formatError(error) };
  }
}
