import { describe, expect, it } from "vite-plus/test";
import {
  base58ToUuid,
  claudeArtifactUrl,
  parseClaudeArtifactId,
  runClaudeArtifact,
  uuidToBase58,
} from "../src/claude-artifacts.ts";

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
});
