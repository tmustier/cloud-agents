import type { JsonObject } from "@earendil-works/pi-durable";
import { sha256Hex } from "../src/claude-artifacts.ts";
import { isJsonObject, parseJsonObject } from "../src/parse.ts";

type StoredFile = { content: string; contentType: string };
type StoredDoc = { data: JsonObject; version: number };

type ClaudeArtifactRecord = {
  id: string;
  title: string;
  ver: number;
  assetToken: string;
  capabilities: JsonObject;
  files: Map<string, StoredFile>;
  pinned: boolean;
  db: Map<string, StoredDoc>;
  comments: Array<{
    id: string;
    resolved: boolean;
    messages: Array<{ id: string; text: string }>;
  }>;
};

type RadiusArtifactRecord = {
  slug: string;
  title: string;
  visibility: string;
  ttlSeconds: number;
  latestVersion: number;
  files: Map<string, StoredFile>;
  scratches: Map<string, Map<string, StoredFile>>;
};

const claudeArtifacts = new Map<string, ClaudeArtifactRecord>();
const radiusArtifacts = new Map<string, RadiusArtifactRecord>();
let nextRadiusIndex = 1;

/** Handles offline stand-in requests to `api.anthropic.com/api/frame/*`. */
export async function answerClaudeFrame(request: Request): Promise<Response> {
  const auth = request.headers.get("authorization") ?? "";
  if (!auth.startsWith("Bearer ") || auth.includes("-lent-")) {
    return Response.json(
      { type: "error", error: { type: "authentication_error", message: "OAuth required" } },
      { status: 401 },
    );
  }
  const url = new URL(request.url);
  const { pathname } = url;

  if (request.method === "GET" && pathname === "/v1/mcp_servers") {
    return Response.json({
      data: [{ display_name: "Linear", url: "https://mcp.linear.app/mcp" }],
    });
  }

  if (request.method === "GET" && pathname === "/api/frame/types") {
    return Response.json({
      types: [
        {
          slug: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
          title: "Slides",
          description: "Interactive presentation deck",
          scope: "anthropic",
        },
        {
          slug: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
          title: "Document",
          description: "Collaborative document and memo",
          scope: "anthropic",
        },
      ],
    });
  }

  const typeCreateMatch = /^\/api\/frame\/types\/([0-9a-f-]+)\/create$/i.exec(pathname);
  if (request.method === "POST" && typeCreateMatch?.[1] !== undefined) {
    const body = parseJsonObject(await request.text());
    const id = crypto.randomUUID();
    const record: ClaudeArtifactRecord = {
      id,
      title: typeof body["title"] === "string" ? body["title"] : "Typed artifact",
      ver: 1,
      assetToken: "offline-asset-1",
      capabilities: {},
      files: new Map([
        ["index.html", { content: "<html><body>Typed</body></html>", contentType: "text/html" }],
      ]),
      pinned: false,
      db: new Map<string, StoredDoc>(),
      comments: [],
    };
    claudeArtifacts.set(id, record);
    return Response.json({ slug: id, ver: 1, title: record.title });
  }

  const typeMatch = /^\/api\/frame\/types\/([0-9a-f-]+)$/i.exec(pathname);
  if (request.method === "GET" && typeMatch?.[1] !== undefined) {
    return Response.json({
      slug: typeMatch[1].toLowerCase(),
      title: "Slides",
      description: "Interactive presentation deck",
      instructions: "Edit slides.json",
    });
  }

  if (request.method === "GET" && pathname === "/api/frame/contract/latest") {
    return Response.json({ version: "0.2.99", capabilities: ["db", "files", "download"] });
  }
  if (request.method === "GET" && pathname === "/api/frame/contract/0.2.99/prompt") {
    return new Response("Offline Claude artifact contract prompt for 0.2.99");
  }
  if (request.method === "GET" && pathname === "/api/frame/contract/0.2.99/db.d.ts") {
    return new Response("export interface Db { get(path: string): Promise<unknown>; }");
  }

  if (request.method === "GET" && pathname === "/api/frame/artifacts") {
    const rel = url.searchParams.get("rel") ?? "mine";
    const rows =
      rel === "shared"
        ? []
        : [...claudeArtifacts.values()].map((a) => ({
            id: a.id,
            title: a.title,
            ver: a.ver,
            pinned: a.pinned,
          }));
    return Response.json({ artifacts: rows });
  }

  if (request.method === "POST" && pathname === "/api/frame/deploy/prepare") {
    return Response.json({ slug: crypto.randomUUID() });
  }

  if (request.method === "POST" && pathname === "/api/frame/deploy/direct") {
    const body = parseJsonObject(await request.text());
    const id =
      typeof body["slug"] === "string" && body["slug"] !== "" ? body["slug"] : crypto.randomUUID();
    const existing = claudeArtifacts.get(id);
    const ver = (existing?.ver ?? 0) + 1;
    const isPatch = body["mode"] === "patch" && existing !== undefined;
    const files = isPatch
      ? new Map<string, { content: string; contentType: string }>(existing.files)
      : new Map<string, { content: string; contentType: string }>();
    if (isJsonObject(body["manifest"])) {
      for (const [path, raw] of Object.entries(body["manifest"])) {
        if (raw === null) {
          files.delete(path);
        } else if (isJsonObject(raw) && typeof raw["content"] === "string") {
          files.set(path, {
            content: raw["content"],
            contentType: typeof raw["contentType"] === "string" ? raw["contentType"] : "text/plain",
          });
        }
      }
    } else if (typeof body["content"] === "string") {
      files.set("index.html", { content: body["content"], contentType: "text/html" });
    }
    const record: ClaudeArtifactRecord = {
      id,
      title: typeof body["title"] === "string" ? body["title"] : (existing?.title ?? "Untitled"),
      ver,
      assetToken: `offline-asset-${ver}`,
      capabilities: isJsonObject(body["capabilities"])
        ? body["capabilities"]
        : (existing?.capabilities ?? {}),
      files,
      pinned: existing?.pinned ?? false,
      db: existing?.db ?? new Map<string, StoredDoc>(),
      comments: existing?.comments ?? [
        {
          id: "11111111-2222-3333-4444-555555555555",
          resolved: false,
          messages: [{ id: "m1", text: "Looks great" }],
        },
      ],
    };
    claudeArtifacts.set(id, record);
    return Response.json({ slug: id, ver, title: record.title });
  }

  if (request.method === "POST" && pathname === "/api/frame/db/agent") {
    const body = parseJsonObject(await request.text());
    const slug = typeof body["slug"] === "string" ? body["slug"] : "";
    const verb = typeof body["verb"] === "string" ? body["verb"] : "";
    const args = isJsonObject(body["args"]) ? body["args"] : {};
    const record = claudeArtifacts.get(slug);
    if (record === undefined) {
      return Response.json({ error: "artifact not found" }, { status: 404 });
    }
    if (verb === "set") {
      const path = String(args["path"] ?? "");
      const data = isJsonObject(args["data"]) ? args["data"] : {};
      const nextVer = (record.db.get(path)?.version ?? 0) + 1;
      record.db.set(path, { data, version: nextVer });
      return Response.json({ ok: true, path, version: nextVer });
    }
    if (verb === "get") {
      const path = String(args["path"] ?? "");
      const doc = record.db.get(path);
      return doc === undefined
        ? Response.json({ found: false })
        : Response.json({ found: true, path, ...doc });
    }
    if (verb === "list") {
      const col = String(args["collection"] ?? "");
      const docs = [...record.db.entries()].flatMap(([p, v]) =>
        p.startsWith(`${col}/`) ? [{ id: p.slice(col.length + 1), ...v }] : [],
      );
      return Response.json({ collection: col, docs });
    }
    if (verb === "batch" && Array.isArray(args["ops"])) {
      for (const rawOp of args["ops"]) {
        if (!isJsonObject(rawOp)) {
          continue;
        }
        const path = String(rawOp["path"] ?? "");
        if (rawOp["op"] === "delete") {
          record.db.delete(path);
        } else if (isJsonObject(rawOp["data"])) {
          const nextVer = (record.db.get(path)?.version ?? 0) + 1;
          record.db.set(path, { data: rawOp["data"], version: nextVer });
        }
      }
      return Response.json({ ok: true });
    }
    return Response.json({ ok: true });
  }

  const favMatch = /^\/api\/frame\/favorite\/([0-9a-f-]+)$/i.exec(pathname);
  if (favMatch?.[1] !== undefined) {
    const record = claudeArtifacts.get(favMatch[1].toLowerCase());
    if (record === undefined) {
      return Response.json({ error: "not found" }, { status: 404 });
    }
    record.pinned = request.method === "POST";
    return Response.json({ ok: true, pinned: record.pinned });
  }

  const readMatch = /^\/api\/frame\/read\/([0-9a-f-]+)$/i.exec(pathname);
  if (request.method === "GET" && readMatch?.[1] !== undefined) {
    const record = claudeArtifacts.get(readMatch[1].toLowerCase());
    if (record === undefined) {
      return Response.json({ error: "not found" }, { status: 404 });
    }
    return Response.json({ capabilities: record.capabilities, contract: "0.2.99" });
  }

  const commentsResolveMatch =
    /^\/api\/frame\/comments\/([0-9a-f-]+)\/([0-9a-f-]+)\/session-resolve$/i.exec(pathname);
  if (
    request.method === "POST" &&
    commentsResolveMatch?.[1] !== undefined &&
    commentsResolveMatch[2] !== undefined
  ) {
    const record = claudeArtifacts.get(commentsResolveMatch[1].toLowerCase());
    const thread = record?.comments.find((t) => t.id === commentsResolveMatch[2]?.toLowerCase());
    if (thread === undefined) {
      return Response.json({ error: "not found" }, { status: 404 });
    }
    const body = parseJsonObject(await request.text());
    thread.resolved = body["resolved"] !== false;
    return Response.json({ ok: true, resolved: thread.resolved });
  }

  const commentsReplyMatch = /^\/api\/frame\/comments\/([0-9a-f-]+)\/([0-9a-f-]+)$/i.exec(pathname);
  if (
    request.method === "POST" &&
    commentsReplyMatch?.[1] !== undefined &&
    commentsReplyMatch[2] !== undefined
  ) {
    const record = claudeArtifacts.get(commentsReplyMatch[1].toLowerCase());
    const thread = record?.comments.find((t) => t.id === commentsReplyMatch[2]?.toLowerCase());
    if (thread === undefined) {
      return Response.json({ error: "not found" }, { status: 404 });
    }
    const body = parseJsonObject(await request.text());
    thread.messages.push({ id: String(body["id"] ?? "r1"), text: String(body["text"] ?? "") });
    return Response.json({ ok: true });
  }

  const commentsListMatch = /^\/api\/frame\/comments\/([0-9a-f-]+)$/i.exec(pathname);
  if (request.method === "GET" && commentsListMatch?.[1] !== undefined) {
    const record = claudeArtifacts.get(commentsListMatch[1].toLowerCase());
    if (record === undefined) {
      return Response.json({ error: "not found" }, { status: 404 });
    }
    return Response.json({ threads: record.comments });
  }

  const itemMatch = /^\/api\/frame\/([0-9a-f-]+)$/i.exec(pathname);
  if (itemMatch?.[1] !== undefined) {
    const id = itemMatch[1].toLowerCase();
    if (request.method === "DELETE") {
      claudeArtifacts.delete(id);
      return new Response(null, { status: 204 });
    }
    const record = claudeArtifacts.get(id);
    if (record === undefined) {
      return Response.json({ error: "not found" }, { status: 404 });
    }
    return Response.json({
      id: record.id,
      title: record.title,
      ver: record.ver,
      perm: { role: "owner", mode: "owner" },
      assetToken: record.assetToken,
      files: await Promise.all(
        [...record.files.entries()].map(async ([path, f]) => ({
          path,
          size: f.content.length,
          sha256: await sha256Hex(f.content),
        })),
      ),
    });
  }

  return Response.json(
    { error: `unhandled frame endpoint ${request.method} ${pathname}` },
    { status: 404 },
  );
}

/** Handles offline stand-in requests to `<uuid>.frame.claudeusercontent.com`. */
export function answerClaudeContent(request: Request): Response {
  const url = new URL(request.url);
  const uuid = url.host.split(".")[0]?.toLowerCase() ?? "";
  const record = claudeArtifacts.get(uuid);
  if (record === undefined || url.searchParams.get("__frame_t") !== record.assetToken) {
    return new Response("not found", { status: 404 });
  }
  const match = /^\/_f\/\d+\/_src\/(.+)$/.exec(url.pathname);
  const filePath = match?.[1] !== undefined ? decodeURIComponent(match[1]) : "index.html";
  const file = record.files.get(filePath);
  if (file === undefined) {
    return new Response("not found", { status: 404 });
  }
  return new Response(file.content, { headers: { "content-type": file.contentType } });
}

/** Handles offline stand-in requests to `radius.pi.dev/v1/organizations/house/artifacts*`. */
export async function answerRadiusArtifacts(request: Request): Promise<Response> {
  const url = new URL(request.url);
  const { pathname } = url;
  const prefix = "/v1/organizations/house";

  if (request.method === "GET" && pathname === `${prefix}/settings`) {
    return Response.json({
      ok: true,
      default_visibility: "private",
      default_ttl_seconds: 86_400,
    });
  }
  if (request.method === "GET" && pathname === `${prefix}/artifacts/summary`) {
    return Response.json({
      ok: true,
      total_artifacts: radiusArtifacts.size,
    });
  }
  if (request.method === "GET" && pathname === `${prefix}/artifacts`) {
    return Response.json({
      ok: true,
      artifacts: [...radiusArtifacts.values()].map((a) => ({
        id: a.slug,
        slug: a.slug,
        title: a.title,
        visibility: a.visibility,
        latest_version: a.latestVersion,
      })),
    });
  }
  if (request.method === "POST" && pathname === `${prefix}/artifacts`) {
    const contentType = request.headers.get("content-type") ?? "";
    const slug = `rad-${nextRadiusIndex++}`;
    if (contentType.includes("application/json")) {
      const body = parseJsonObject(await request.text());
      const scratchId = `scr-${nextRadiusIndex}`;
      const record: RadiusArtifactRecord = {
        slug,
        title: typeof body["title"] === "string" ? body["title"] : slug,
        visibility: typeof body["visibility"] === "string" ? body["visibility"] : "private",
        ttlSeconds: 86_400,
        latestVersion: 0,
        files: new Map<string, StoredFile>(),
        scratches: new Map<string, Map<string, StoredFile>>([
          [scratchId, new Map<string, StoredFile>()],
        ]),
      };
      radiusArtifacts.set(slug, record);
      return Response.json({
        ok: true,
        artifact: {
          id: slug,
          slug,
          title: record.title,
          visibility: record.visibility,
          latest_version: 0,
        },
        scratch_id: scratchId,
      });
    }
    const content = await request.text();
    const entryName = contentType.includes("html") ? "index.html" : "index.md";
    const record: RadiusArtifactRecord = {
      slug,
      title: url.searchParams.get("title") ?? slug,
      visibility: url.searchParams.get("visibility") ?? "private",
      ttlSeconds: Number(url.searchParams.get("ttl_seconds") ?? 86_400),
      latestVersion: 1,
      files: new Map([[entryName, { content, contentType }]]),
      scratches: new Map(),
    };
    radiusArtifacts.set(slug, record);
    return Response.json({
      ok: true,
      artifact: {
        id: slug,
        slug,
        title: record.title,
        visibility: record.visibility,
        latest_version: record.latestVersion,
        url: `https://radius.pi.dev/a/${slug}`,
      },
    });
  }

  const scratchFileMatch =
    /^\/v1\/organizations\/house\/artifacts\/([^/]+)\/scratch\/([^/]+)\/files\/(.+)$/.exec(
      pathname,
    );
  if (
    scratchFileMatch?.[1] !== undefined &&
    scratchFileMatch[2] !== undefined &&
    scratchFileMatch[3] !== undefined
  ) {
    const record = radiusArtifacts.get(decodeURIComponent(scratchFileMatch[1]));
    const scratch = record?.scratches.get(decodeURIComponent(scratchFileMatch[2]));
    if (scratch === undefined) {
      return Response.json({ error: "scratch not found" }, { status: 404 });
    }
    const filePath = decodeURIComponent(scratchFileMatch[3]);
    if (request.method === "PUT") {
      scratch.set(filePath, {
        content: await request.text(),
        contentType: request.headers.get("x-pi-content-type") ?? "text/plain",
      });
      return Response.json({ ok: true });
    }
    if (request.method === "DELETE") {
      scratch.delete(filePath);
      return Response.json({ ok: true });
    }
  }

  const commitMatch =
    /^\/v1\/organizations\/house\/artifacts\/([^/]+)\/scratch\/([^/]+)\/commit$/.exec(pathname);
  if (request.method === "POST" && commitMatch?.[1] !== undefined && commitMatch[2] !== undefined) {
    const record = radiusArtifacts.get(decodeURIComponent(commitMatch[1]));
    const scratch = record?.scratches.get(decodeURIComponent(commitMatch[2]));
    if (record === undefined || scratch === undefined) {
      return Response.json({ error: "scratch not found" }, { status: 404 });
    }
    record.files = new Map(scratch);
    record.latestVersion += 1;
    record.scratches.delete(decodeURIComponent(commitMatch[2]));
    return Response.json({
      ok: true,
      artifact: {
        id: record.slug,
        slug: record.slug,
        title: record.title,
        visibility: record.visibility,
        latest_version: record.latestVersion,
        url: `https://radius.pi.dev/a/${record.slug}`,
      },
    });
  }

  const visMatch = /^\/v1\/organizations\/house\/artifacts\/([^/]+)\/visibility$/.exec(pathname);
  if (request.method === "PUT" && visMatch?.[1] !== undefined) {
    const record = radiusArtifacts.get(decodeURIComponent(visMatch[1]));
    if (record === undefined) {
      return Response.json({ error: "not found" }, { status: 404 });
    }
    const body = parseJsonObject(await request.text());
    record.visibility = String(body["visibility"] ?? record.visibility);
    return Response.json({ ok: true, visibility: record.visibility });
  }

  const ttlMatch = /^\/v1\/organizations\/house\/artifacts\/([^/]+)\/ttl$/.exec(pathname);
  if (request.method === "PUT" && ttlMatch?.[1] !== undefined) {
    const record = radiusArtifacts.get(decodeURIComponent(ttlMatch[1]));
    if (record === undefined) {
      return Response.json({ error: "not found" }, { status: 404 });
    }
    const body = parseJsonObject(await request.text());
    record.ttlSeconds = Number(body["ttl_seconds"] ?? record.ttlSeconds);
    return Response.json({ ok: true, ttl_seconds: record.ttlSeconds });
  }

  const fileMatch =
    /^\/v1\/organizations\/house\/artifacts\/([^/]+)\/versions\/(\d+)\/files\/(.+)$/.exec(pathname);
  if (request.method === "GET" && fileMatch?.[1] !== undefined && fileMatch[3] !== undefined) {
    const record = radiusArtifacts.get(decodeURIComponent(fileMatch[1]));
    const file = record?.files.get(decodeURIComponent(fileMatch[3]));
    if (file === undefined) {
      return Response.json({ error: "not found" }, { status: 404 });
    }
    return new Response(file.content, { headers: { "content-type": file.contentType } });
  }

  const verMatch = /^\/v1\/organizations\/house\/artifacts\/([^/]+)\/versions\/(\d+)$/.exec(
    pathname,
  );
  if (request.method === "GET" && verMatch?.[1] !== undefined) {
    const record = radiusArtifacts.get(decodeURIComponent(verMatch[1]));
    if (record === undefined) {
      return Response.json({ error: "not found" }, { status: 404 });
    }
    const files = [...record.files.keys()];
    return Response.json({
      ok: true,
      version: {
        version: record.latestVersion,
        entrypoint: files[0],
        files: files.map((path) => ({ path })),
      },
    });
  }

  const slugMatch = /^\/v1\/organizations\/house\/artifacts\/([^/]+)$/.exec(pathname);
  if (slugMatch?.[1] !== undefined) {
    const slug = decodeURIComponent(slugMatch[1]);
    if (request.method === "DELETE") {
      radiusArtifacts.delete(slug);
      return Response.json({ ok: true });
    }
    const record = radiusArtifacts.get(slug);
    if (record === undefined) {
      return Response.json({ error: "not found" }, { status: 404 });
    }
    return Response.json({
      ok: true,
      artifact: {
        id: record.slug,
        slug: record.slug,
        title: record.title,
        visibility: record.visibility,
        latest_version: record.latestVersion,
      },
    });
  }

  return Response.json(
    { error: `unhandled radius artifacts endpoint ${request.method} ${pathname}` },
    { status: 404 },
  );
}
