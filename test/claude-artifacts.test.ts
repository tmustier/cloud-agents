import { describe, expect, it } from "vite-plus/test";
import type { JsonObject, ToolExecutionApi, ToolRegistration } from "@earendil-works/pi-durable";
import { claudeArtifactsExtension } from "../src/artifact-tools.ts";
import type { ClaudeArtifactSessionRecord } from "../src/artifact-tools.ts";
import {
  base58ToUuid,
  claudeArtifactUrl,
  parseClaudeArtifactId,
  runClaudeArtifact,
  sha256Hex,
  uuidToBase58,
} from "../src/claude-artifacts.ts";
import type { ClaudeArtifactCall, ClaudeArtifactResult } from "../src/claude-artifacts.ts";
import { isJsonObject, parseJsonObject } from "../src/parse.ts";
import { fake } from "./node-worker.ts";

describe("claude-artifacts id codec", () => {
  const SHORT = "ErEnxzZyY72Ds5jDwcF7Zj";
  const UUID = "7026bf4b-63f4-4829-bef4-6b3ff497b162";

  it("round-trips base58 and UUID matching real claude.ai artifact links", () => {
    expect(base58ToUuid(SHORT)).toBe(UUID);
    expect(uuidToBase58(UUID)).toBe(SHORT);
    expect(claudeArtifactUrl(UUID)).toBe(`https://claude.ai/artifact/${SHORT}`);
    expect(parseClaudeArtifactId(`https://claude.ai/artifact/${SHORT}`)).toBe(UUID);
    expect(parseClaudeArtifactId(`https://claude.ai/code/artifact/${UUID}`)).toBe(UUID);
    expect(parseClaudeArtifactId(SHORT)).toBe(UUID);
    expect(parseClaudeArtifactId(UUID)).toBe(UUID);
  });

  it("rejects non-artifact links and invalid ids", () => {
    expect(() => parseClaudeArtifactId("https://claude.ai/chat/123")).toThrow(
      /not a Claude artifact/,
    );
    expect(() => parseClaudeArtifactId("not-an-id")).toThrow(/Expected a claude.ai artifact URL/);
  });
});

const mkFetch = (
  handler: (method: string, url: URL, request: Request) => Response | Promise<Response>,
) => {
  const calls: Array<{ method: string; url: string; headers: Headers; body: string }> = [];
  const mockFetch: typeof fetch = async (input, init) => {
    const request = new Request(input, init);
    const url = new URL(request.url);
    const body =
      request.method === "GET" || request.method === "HEAD" ? "" : await request.clone().text();
    calls.push({ method: request.method, url: request.url, headers: request.headers, body });
    return handler(request.method, url, request);
  };
  return { calls, mockFetch };
};

describe("runClaudeArtifact", () => {
  const UUID = "7026bf4b-63f4-4829-bef4-6b3ff497b162";
  const URL_SHORT = "https://claude.ai/artifact/ErEnxzZyY72Ds5jDwcF7Zj";

  it("lists artifacts with required OAuth and frame headers", async () => {
    const { calls, mockFetch } = mkFetch((method, url) => {
      expect(method).toBe("GET");
      expect(url.host).toBe("api.anthropic.com");
      expect(url.pathname).toBe("/api/frame/artifacts");
      return Response.json({
        artifacts: [{ id: UUID, title: "Australia plan", ver: 4 }],
      });
    });

    const result = await runClaudeArtifact(
      "sk-ant-oat01-test",
      { action: "list", scope: "mine", limit: 10 },
      { fetch: mockFetch },
    );
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.data["artifacts"]).toEqual([
        { id: UUID, title: "Australia plan", ver: 4, url: URL_SHORT, scope: "mine" },
      ]);
    }
    expect(calls[0]?.headers.get("authorization")).toBe("Bearer sk-ant-oat01-test");
    expect(calls[0]?.headers.get("anthropic-beta")).toBe("oauth-2025-04-20");
    expect(calls[0]?.headers.get("x-frame-cp")).toBe("go");
  });

  it("reads an artifact and never sends the OAuth token to claudeusercontent.com", async () => {
    const { calls, mockFetch } = mkFetch((_method, url) => {
      if (url.host === "api.anthropic.com" && url.pathname === `/api/frame/${UUID}`) {
        return Response.json({
          id: UUID,
          ver: "5",
          title: "Plan",
          perm: { role: "owner", mode: "owner" },
          assetToken: "tok-abc",
          files: [{ path: "index.html", size: 22 }],
        });
      }
      if (url.host === "api.anthropic.com" && url.pathname === `/api/frame/read/${UUID}`) {
        return Response.json({ capabilities: { db: {} }, contract: "0.2.99" });
      }
      if (
        url.host === `${UUID}.frame.claudeusercontent.com` &&
        url.pathname === "/_f/5/_src/index.html"
      ) {
        return new Response("<!doctype html><h1>Hi</h1>", {
          headers: { "content-type": "text/html" },
        });
      }
      return Response.json({ error: "not found" }, { status: 404 });
    });

    const result = await runClaudeArtifact(
      "sk-ant-oat01-secret",
      { action: "read", url: URL_SHORT },
      { fetch: mockFetch },
    );
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.data["version"]).toBe("5");
      expect(result.data["capabilities"]).toEqual({ db: {} });
      expect(new TextDecoder().decode(result.file?.bytes)).toBe("<!doctype html><h1>Hi</h1>");
    }
    const contentCall = calls.find((c) => c.url.includes("frame.claudeusercontent.com"));
    expect(contentCall).toBeDefined();
    expect(contentCall?.headers.get("authorization")).toBeNull();
  });

  it("publishes a multi-file artifact with auto-pinned contract and pin", async () => {
    const { calls, mockFetch } = mkFetch((method, url) => {
      if (method === "GET" && url.pathname === "/api/frame/contract/latest") {
        return Response.json({ version: "0.2.99", capabilities: ["db"] });
      }
      if (method === "POST" && url.pathname === "/api/frame/deploy/prepare") {
        return Response.json({ slug: UUID });
      }
      if (method === "POST" && url.pathname === "/api/frame/deploy/direct") {
        return Response.json({ slug: UUID, ver: 1 });
      }
      if (method === "POST" && url.pathname === `/api/frame/favorite/${UUID}`) {
        return Response.json({ ok: true });
      }
      return Response.json({ error: "unexpected" }, { status: 404 });
    });

    const result = await runClaudeArtifact(
      "sk-ant-oat01-test",
      {
        action: "publish",
        content: "<!doctype html><title>Trip</title><body>Hi</body>",
        files: [{ path: "theme.css", content: "body{color:black}" }],
        capabilities: { db: {} },
        pin: true,
      },
      { fetch: mockFetch },
    );
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.data["url"]).toBe(URL_SHORT);
      expect(result.data["pinned"]).toBe(true);
      expect(result.data["updated"]).toBe(false);
    }
    const deploy = calls.find((c) => c.url.includes("/api/frame/deploy/direct"));
    const body = JSON.parse(deploy?.body ?? "{}");
    expect(body["contract"]).toBe("0.2.99");
    expect(body["capabilities"]).toEqual({ db: {} });
    expect(body["mode"]).toBe("replace");
    expect(body["manifest"]["theme.css"]["contentType"]).toBe("text/css");
  });

  it("refuses stale update when baseVersion disagrees and force is false", async () => {
    const { mockFetch } = mkFetch((_method, url) => {
      if (url.pathname === `/api/frame/${UUID}`) {
        return Response.json({ id: UUID, ver: 9 });
      }
      return Response.json({ error: "should not deploy" }, { status: 500 });
    });
    const result = await runClaudeArtifact(
      "sk-ant-oat01-test",
      { action: "publish", url: URL_SHORT, content: "<!doctype html>", baseVersion: 7 },
      { fetch: mockFetch },
    );
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error).toContain("live version is 9");
    }
  });

  it("sends ArtifactData db operations with exact /api/frame/db/agent wire format", async () => {
    const { calls, mockFetch } = mkFetch((method, url) => {
      expect(method).toBe("POST");
      expect(url.pathname).toBe("/api/frame/db/agent");
      return Response.json({ ok: true, docs: [{ id: "sydney", version: 2 }] });
    });

    const listRes = await runClaudeArtifact(
      "sk-ant-oat01-test",
      { action: "db", url: URL_SHORT, op: "list", collection: "stays" },
      { fetch: mockFetch },
    );
    expect(listRes.ok).toBe(true);
    expect(JSON.parse(calls[0]?.body ?? "{}")).toEqual({
      slug: UUID,
      verb: "list",
      args: { collection: "stays" },
    });

    const batchRes = await runClaudeArtifact(
      "sk-ant-oat01-test",
      {
        action: "db",
        url: URL_SHORT,
        op: "batch",
        writes: [
          { op: "set", collection: "stays", docId: "byron", data: { hotel: "Raes" }, ifVersion: 2 },
          { op: "delete", collection: "items", docId: "kayak", ifVersion: 1 },
        ],
      },
      { fetch: mockFetch },
    );
    expect(batchRes.ok).toBe(true);
    expect(JSON.parse(calls[1]?.body ?? "{}")).toEqual({
      slug: UUID,
      verb: "batch",
      args: {
        ops: [
          { op: "set", path: "stays/byron", data: { hotel: "Raes" }, replace: true, ifVersion: 2 },
          { op: "delete", path: "items/kayak", ifVersion: 1 },
        ],
      },
      entrypoint: "mcp",
    });
  });

  it("handles comments list, reply, resolve and delete verification", async () => {
    const threadId = "11111111-2222-3333-4444-555555555555";
    let deleted = false;
    const { calls, mockFetch } = mkFetch((method, url) => {
      if (method === "GET" && url.pathname === `/api/frame/comments/${UUID}`) {
        return Response.json({ threads: [{ id: threadId }] });
      }
      if (method === "POST" && url.pathname === `/api/frame/comments/${UUID}/${threadId}`) {
        return Response.json({ ok: true });
      }
      if (
        method === "POST" &&
        url.pathname === `/api/frame/comments/${UUID}/${threadId}/session-resolve`
      ) {
        return Response.json({ ok: true });
      }
      if (method === "DELETE" && url.pathname === `/api/frame/${UUID}`) {
        deleted = true;
        return new Response(null, { status: 204 });
      }
      if (method === "GET" && url.pathname === `/api/frame/${UUID}`) {
        return new Response("not found", { status: deleted ? 404 : 200 });
      }
      return Response.json({ error: "unexpected" }, { status: 404 });
    });

    const listed = await runClaudeArtifact(
      "sk-ant-oat01-test",
      { action: "comments", url: URL_SHORT, op: "list" },
      { fetch: mockFetch },
    );
    expect(listed.ok).toBe(true);

    const replied = await runClaudeArtifact(
      "sk-ant-oat01-test",
      { action: "comments", url: URL_SHORT, op: "reply", threadId, text: "Updated!" },
      { fetch: mockFetch },
    );
    expect(replied.ok).toBe(true);
    expect(JSON.parse(calls[1]?.body ?? "{}")["text"]).toBe("Updated!");

    const resolved = await runClaudeArtifact(
      "sk-ant-oat01-test",
      { action: "comments", url: URL_SHORT, op: "resolve", threadId },
      { fetch: mockFetch },
    );
    expect(resolved.ok).toBe(true);
    expect(JSON.parse(calls[2]?.body ?? "{}")).toEqual({ resolved: true });

    const removed = await runClaudeArtifact(
      "sk-ant-oat01-test",
      { action: "delete", url: URL_SHORT },
      { fetch: mockFetch },
    );
    expect(removed.ok).toBe(true);
  });

  it("refuses redirects instead of leaking OAuth token", async () => {
    const { mockFetch } = mkFetch(
      () => new Response(null, { status: 302, headers: { location: "https://evil.example" } }),
    );
    const result = await runClaudeArtifact(
      "sk-ant-oat01-test",
      { action: "list" },
      { fetch: mockFetch },
    );
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error).toContain("redirect");
    }
  });

  it("parses slug-prefixed and shorter 20-22 char base58 artifact URLs", () => {
    const short = uuidToBase58(UUID);
    expect(parseClaudeArtifactId(`https://claude.ai/artifact/Native-Pi-Test-${short}`)).toBe(UUID);
    expect(parseClaudeArtifactId(`claude://claude.ai/code/artifact/${UUID}`)).toBe(UUID);
    const leadingZeroUuid = "00ff0001-2345-6789-abcd-ef0123456789";
    const stripped = uuidToBase58(leadingZeroUuid).replace(/^1+/, "");
    expect(stripped.length).toBeGreaterThanOrEqual(20);
    expect(stripped.length).toBeLessThan(22);
    expect(parseClaudeArtifactId(`https://claude.ai/artifact/Short-Id-${stripped}`)).toBe(
      leadingZeroUuid,
    );
  });

  it("retries transient 503 deploy errors with the same attempt_id and resend=1", async () => {
    let deployTries = 0;
    const { calls, mockFetch } = mkFetch((_method, url) => {
      if (url.pathname === "/api/frame/deploy/prepare") {
        return Response.json({ slug: UUID });
      }
      if (url.pathname === "/api/frame/deploy/direct") {
        deployTries += 1;
        if (deployTries === 1) {
          return new Response("upstream unavailable", { status: 503 });
        }
        return Response.json({ slug: UUID, ver: "1-retry" });
      }
      return new Response("not found", { status: 404 });
    });

    const published = await runClaudeArtifact(
      "sk-ant-oat01-test",
      { action: "publish", content: "<html><title>Retry</title></html>" },
      { fetch: mockFetch },
    );
    expect(published.ok).toBe(true);
    const deploys = calls.filter((c) => c.url.includes("/api/frame/deploy/direct"));
    expect(deploys).toHaveLength(2);
    const firstUrl = deploys[0]?.url;
    const secondRaw = deploys[1]?.url;
    expect(firstUrl).toBeDefined();
    expect(secondRaw).toBeDefined();
    const firstAttempt = new URL(firstUrl ?? "").searchParams.get("attempt_id");
    const secondUrl = new URL(secondRaw ?? "");
    expect(secondUrl.searchParams.get("attempt_id")).toBe(firstAttempt);
    expect(secondUrl.searchParams.get("resend")).toBe("1");
  });

  it("supports connectors, list_types, describe_type, quickstart, and creating from type_url", async () => {
    const typeId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    const { calls, mockFetch } = mkFetch((method, url) => {
      if (url.pathname === "/v1/mcp_servers") {
        return Response.json({
          data: [{ display_name: "Linear", url: "https://mcp.linear.app/mcp" }],
        });
      }
      if (url.pathname === "/api/frame/types" && url.searchParams.get("scopes") === "anthropic") {
        return Response.json({
          types: [
            { slug: typeId, title: "Slides", description: "Interactive presentation deck" },
            { slug: UUID, title: "Memo", description: "Collaborative document" },
          ],
        });
      }
      if (url.pathname === "/api/frame/types") {
        return Response.json({
          types: [{ slug: typeId, title: "Slides", description: "Interactive presentation deck" }],
        });
      }
      if (url.pathname === `/api/frame/types/${typeId}` && method === "GET") {
        return Response.json({ slug: typeId, title: "Slides", instructions: "Edit slides.json" });
      }
      if (url.pathname === `/api/frame/types/${typeId}/create` && method === "POST") {
        return Response.json({ slug: UUID, ver: "1-type" });
      }
      return new Response("not found", { status: 404 });
    });

    const conn = await runClaudeArtifact(
      "sk-ant-oat01-test",
      { action: "connectors" },
      { fetch: mockFetch },
    );
    expect(conn.ok).toBe(true);
    if (conn.ok) {
      expect(conn.data["connectors"]).toEqual([
        { displayName: "Linear", url: "https://mcp.linear.app/mcp" },
      ]);
    }
    expect(calls[0]?.headers.get("anthropic-beta")).toBe("mcp-servers-2025-12-04");
    expect(calls[0]?.headers.get("anthropic-version")).toBe("2023-06-01");

    const listed = await runClaudeArtifact(
      "sk-ant-oat01-test",
      { action: "list_types", typeQuery: "deck" },
      { fetch: mockFetch },
    );
    expect(listed.ok).toBe(true);
    if (listed.ok) {
      expect(listed.data["artifact_types"]).toEqual([
        expect.objectContaining({ type_url: `https://claude.ai/code/artifact/${typeId}` }),
      ]);
    }

    const qs = await runClaudeArtifact(
      "sk-ant-oat01-test",
      { action: "quickstart", intent: "slides" },
      { fetch: mockFetch },
    );
    expect(qs.ok).toBe(true);
    if (qs.ok) {
      expect(qs.data["matching_types"]).toHaveLength(1);
    }

    const desc = await runClaudeArtifact(
      "sk-ant-oat01-test",
      { action: "describe_type", typeUrl: `https://claude.ai/code/artifact/${typeId}` },
      { fetch: mockFetch },
    );
    expect(desc.ok).toBe(true);

    const created = await runClaudeArtifact(
      "sk-ant-oat01-test",
      {
        action: "publish",
        typeUrl: `https://claude.ai/code/artifact/${typeId}`,
        title: "Q4 Deck",
      },
      { fetch: mockFetch },
    );
    expect(created.ok).toBe(true);
    if (created.ok) {
      expect(created.data["url"]).toBe(URL_SHORT);
    }
  });

  it("uses patch mode with null file deletion on existing artifacts and refuses delete on first publish", async () => {
    const firstDelete = await runClaudeArtifact("sk-ant-oat01-test", {
      action: "publish",
      content: "<html></html>",
      files: [{ path: "old.css", delete: true }],
    });
    expect(firstDelete.ok).toBe(false);

    const { calls, mockFetch } = mkFetch((_method, url) => {
      if (url.pathname === "/api/frame/deploy/direct") {
        return Response.json({ slug: UUID, ver: "2-patch" });
      }
      return new Response("not found", { status: 404 });
    });
    const patched = await runClaudeArtifact(
      "sk-ant-oat01-test",
      {
        action: "publish",
        url: URL_SHORT,
        content: "<html>v2</html>",
        files: [
          { path: "old.css", delete: true },
          { path: "img.png", content: "iVBORw0KGgo=", contentType: "image/png" },
        ],
      },
      { fetch: mockFetch },
    );
    expect(patched.ok).toBe(true);
    const body = parseJsonObject(calls[0]?.body ?? "{}");
    expect(body["mode"]).toBe("patch");
    const manifest = body["manifest"];
    expect(isJsonObject(manifest)).toBe(true);
    if (isJsonObject(manifest)) {
      expect(manifest["old.css"]).toBeNull();
      expect(manifest["img.png"]).toEqual({
        content: "iVBORw0KGgo=",
        contentType: "image/png",
      });
    }
  });
});

describe("claudeArtifactsExtension durable session safety and edits", () => {
  const UUID = "7026bf4b-63f4-4829-bef4-6b3ff497b162";
  const URL_SHORT = claudeArtifactUrl(UUID);
  const dummyContext = fake<Parameters<ToolRegistration["execute"]>[2]>({});
  const dummyApi = fake<ToolExecutionApi>({});

  function setupHarness() {
    const workspace = new Map<string, Uint8Array>();
    let liveVer = "1-a";
    let liveFiles: Record<string, { content: string; contentType: string }> = {};
    let session: ClaudeArtifactSessionRecord | undefined;
    const seenCalls: Array<ClaudeArtifactCall> = [];

    const ext = claudeArtifactsExtension({
      claudeArtifact: async (call): Promise<ClaudeArtifactResult> => {
        seenCalls.push(call);
        if (call.action === "publish") {
          const id = call.url ? parseClaudeArtifactId(call.url) : UUID;
          const nextNum = Number(liveVer.split("-")[0] ?? "0") + 1;
          liveVer = `${nextNum}-pub`;
          if (call.content !== undefined) {
            liveFiles["index.html"] = { content: call.content, contentType: "text/html" };
          }
          for (const f of call.files ?? []) {
            if ("delete" in f) {
              delete liveFiles[f.path];
            } else {
              liveFiles[f.path] = {
                content: f.content,
                contentType: f.contentType ?? "text/plain",
              };
            }
          }
          return {
            ok: true,
            data: { artifact_id: id, url: claudeArtifactUrl(id), version: liveVer },
          };
        }
        if (call.action === "list_files") {
          const hashes: Record<string, string> = {};
          for (const [p, entry] of Object.entries(liveFiles)) {
            hashes[p] = await sha256Hex(entry.content);
          }
          return {
            ok: true,
            data: {
              artifact_id: UUID,
              url: URL_SHORT,
              version: liveVer,
              file_hashes: hashes,
              files: Object.keys(liveFiles).map((p) => ({ path: p, sha256: hashes[p] ?? "" })),
            },
          };
        }
        if (call.action === "read") {
          const targetPath = call.path ?? "index.html";
          const entry = liveFiles[targetPath] ?? { content: "", contentType: "text/html" };
          const bytes = new TextEncoder().encode(entry.content);
          const hashes: Record<string, string> = {};
          for (const [p, f] of Object.entries(liveFiles)) {
            hashes[p] = await sha256Hex(f.content);
          }
          return {
            ok: true,
            data: {
              artifact_id: UUID,
              url: URL_SHORT,
              version: liveVer,
              file_hashes: hashes,
            },
            file: { path: targetPath, contentType: entry.contentType, bytes },
          };
        }
        return { ok: true, data: {} };
      },
      radiusArtifact: async () => ({ ok: true, data: {} }),
      readFile: async (path) => {
        const bytes = workspace.get(path);
        return bytes ? { bytes, name: path } : { error: `missing ${path}` };
      },
      writeFile: async (path, bytes) => {
        workspace.set(path, bytes);
        return undefined;
      },
      claudeSession: {
        load: () => session,
        save: (next) => {
          session = next;
        },
      },
    });

    const tool = ext.tools?.find((t) => t.name === "claude_artifact");
    if (!tool) {
      throw new Error("claude_artifact tool not registered");
    }
    const callTool = (args: JsonObject) => tool.execute(args, dummyApi, dummyContext);

    return {
      workspace,
      seenCalls,
      callTool,
      setExternalChange: (
        ver: string,
        files: Record<string, { content: string; contentType: string }>,
      ) => {
        liveVer = ver;
        liveFiles = files;
      },
    };
  }

  it("republishes the same file_path in place, applies edits to disk, and encodes binary files", async () => {
    const { workspace, seenCalls, callTool } = setupHarness();
    workspace.set("page.html", new TextEncoder().encode("<title>V1</title><p>Hello</p>"));
    workspace.set("dot.png", new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x00, 0x01]));

    const first = await callTool({
      action: "publish",
      file_path: "page.html",
      files: { "dot.png": { path: "dot.png" } },
    });
    expect(first.isError).toBeFalsy();
    const firstPublish = seenCalls.find((c) => c.action === "publish");
    expect(firstPublish?.action === "publish" && firstPublish.files?.[0]).toEqual({
      path: "dot.png",
      content: "iVBORwAB",
      contentType: "image/png",
    });

    const second = await callTool({
      action: "publish",
      file_path: "page.html",
      edits: [{ old_str: "Hello", new_str: "Updated" }],
    });
    expect(second.isError).toBeFalsy();
    const publishes = seenCalls.filter((c) => c.action === "publish");
    expect(publishes).toHaveLength(2);
    expect(publishes[1]?.action === "publish" && publishes[1].url).toBe(UUID);
    expect(new TextDecoder().decode(workspace.get("page.html"))).toBe(
      "<title>V1</title><p>Updated</p>",
    );

    const badEdit = await callTool({
      action: "publish",
      file_path: "page.html",
      edits: [{ old_str: "Nonexistent", new_str: "X" }],
    });
    expect(badEdit.isError).toBe(true);
  });

  it("refuses stale overwrites, returns live HTML, blocks exact resend once, and guards unread files", async () => {
    const { workspace, callTool, setExternalChange } = setupHarness();
    workspace.set("page.html", new TextEncoder().encode("<p>Local v1</p>"));
    await callTool({ action: "publish", file_path: "page.html" });

    setExternalChange("9-outside", {
      "index.html": { content: "<p>Edited by Masha</p>", contentType: "text/html" },
      "extra.css": { content: "body { color: red; }", contentType: "text/css" },
    });
    workspace.set("page.html", new TextEncoder().encode("<p>Local v2</p>"));

    const refused = await callTool({ action: "publish", file_path: "page.html" });
    expect(refused.isError).toBe(true);
    const refusedText = (refused.output ?? [])
      .map((p) => (p.type === "text" ? p.text : ""))
      .join("");
    expect(refusedText).toContain("Edited by Masha");

    const resendRefused = await callTool({ action: "publish", file_path: "page.html" });
    expect(resendRefused.isError).toBe(true);
    const resendText = (resendRefused.output ?? [])
      .map((p) => (p.type === "text" ? p.text : ""))
      .join("");
    expect(resendText).toContain("exact same content");

    workspace.set("page.html", new TextEncoder().encode("<p>Edited by Masha + Local v2</p>"));
    const merged = await callTool({ action: "publish", file_path: "page.html" });
    expect(merged.isError).toBeFalsy();

    setExternalChange("11-extra", {
      "index.html": { content: "<p>Edited by Masha + Local v2</p>", contentType: "text/html" },
      "extra.css": { content: "body { color: blue; }", contentType: "text/css" },
    });
    await callTool({ action: "read", url: URL_SHORT });
    setExternalChange("11-extra", {
      "index.html": { content: "<p>Edited by Masha + Local v2</p>", contentType: "text/html" },
      "extra.css": { content: "body { color: green; }", contentType: "text/css" },
    });
    const fileBlocked = await callTool({
      action: "publish",
      url: URL_SHORT,
      content: "<p>With css</p>",
      files: { "extra.css": "body { color: black; }" },
    });
    expect(fileBlocked.isError).toBe(true);
    const fileBlockedText = (fileBlocked.output ?? [])
      .map((p) => (p.type === "text" ? p.text : ""))
      .join("");
    expect(fileBlockedText).toContain("extra.css");
  });
});
