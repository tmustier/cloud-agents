import { describe, expect, it } from "vite-plus/test";
import {
  normalizeRadiusPath,
  parseRadiusSlug,
  radiusDirectContentType,
  runRadiusArtifact,
} from "../src/radius-artifacts.ts";

describe("radius-artifacts helpers", () => {
  it("parses slugs and full URLs and rejects traversal", () => {
    expect(parseRadiusSlug("trip-plan")).toBe("trip-plan");
    expect(parseRadiusSlug("https://radius.pi.dev/a/trip-plan?v=2")).toBe("trip-plan");
    expect(parseRadiusSlug("https://radius.earendil.com/artifact/01m86yxaqse4nt0t25pq2jz1fj")).toBe(
      "01m86yxaqse4nt0t25pq2jz1fj",
    );
    expect(parseRadiusSlug("https://radius.pi.dev/artifacts/trip_2026")).toBe("trip_2026");
    expect(() => parseRadiusSlug("../secret")).toThrow(/Invalid Radius artifact slug/);
    expect(() => parseRadiusSlug("")).toThrow(/required/);
  });

  it("normalizes paths and rejects traversal", () => {
    expect(normalizeRadiusPath("/assets/app.js")).toBe("assets/app.js");
    expect(normalizeRadiusPath("index.html")).toBe("index.html");
    expect(() => normalizeRadiusPath("../escape.html")).toThrow(/Invalid artifact file path/);
    expect(() => normalizeRadiusPath("a//b")).toThrow(/Invalid artifact file path/);
  });

  it("infers direct publish content types", () => {
    const html = new TextEncoder().encode("<!doctype html><h1>Hi</h1>");
    expect(radiusDirectContentType(undefined, undefined, html)).toBe("text/html");
    expect(radiusDirectContentType(undefined, "chart.mmd", new Uint8Array())).toBe(
      "text/vnd.mermaid",
    );
    expect(radiusDirectContentType(undefined, "data.json", new Uint8Array())).toBe(
      "application/vnd.radius-artifact+json",
    );
    expect(radiusDirectContentType("text/csv", "notes.txt", new Uint8Array())).toBe("text/csv");
  });
});

const mkFetch = (
  handler: (method: string, url: URL, request: Request) => Response | Promise<Response>,
) => {
  const calls: Array<{ method: string; path: string; headers: Headers; body: string }> = [];
  const mockFetch: typeof fetch = async (input, init) => {
    const request = new Request(input, init);
    const url = new URL(request.url);
    const body =
      request.method === "GET" || request.method === "HEAD" ? "" : await request.clone().text();
    calls.push({
      method: request.method,
      path: `${url.pathname}${url.search}`,
      headers: request.headers,
      body,
    });
    if (url.pathname === "/v1/context") {
      return Response.json({ actor: { principal_id: "u1" }, organization: { id: "org-1" } });
    }
    return handler(request.method, url, request);
  };
  return { calls, mockFetch };
};

describe("runRadiusArtifact", () => {
  it("lists artifacts with query filters and Bearer auth", async () => {
    const { calls, mockFetch } = mkFetch((method, url) => {
      expect(method).toBe("GET");
      expect(url.pathname).toBe("/v1/organizations/org-1/artifacts");
      expect(url.searchParams.get("q")).toBe("demo");
      expect(url.searchParams.get("visibility")).toBe("public");
      return Response.json({ ok: true, artifacts: [{ id: "demo-1", title: "Demo" }] });
    });

    const result = await runRadiusArtifact(
      "rad-token",
      { action: "list", q: "demo", visibility: "public" },
      { fetch: mockFetch },
    );
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.data["organization_id"]).toBe("org-1");
      expect(result.data["artifacts"]).toEqual([{ id: "demo-1", title: "Demo" }]);
    }
    expect(calls[0]?.headers.get("authorization")).toBe("Bearer rad-token");
  });

  it("publishes a single-file artifact directly and updates an existing slug", async () => {
    const { calls, mockFetch } = mkFetch((method, url) => {
      expect(method).toBe("POST");
      if (url.pathname === "/v1/organizations/org-1/artifacts") {
        return Response.json({
          ok: true,
          artifact: { id: "plan-1", latest_version: 1, url: "https://radius.pi.dev/a/plan-1" },
        });
      }
      if (url.pathname === "/v1/organizations/org-1/artifacts/plan-1/versions") {
        return Response.json({
          ok: true,
          artifact: { id: "plan-1", latest_version: 2, url: "https://radius.pi.dev/a/plan-1" },
        });
      }
      return Response.json({ error: "unexpected" }, { status: 404 });
    });

    const html = new TextEncoder().encode("<!doctype html><title>Plan</title>");
    const created = await runRadiusArtifact(
      "rad-token",
      {
        action: "publish",
        title: "Plan",
        visibility: "private",
        file: { bytes: html, name: "plan.html" },
      },
      { fetch: mockFetch },
    );
    expect(created.ok).toBe(true);
    expect(calls[1]?.headers.get("content-type")).toBe("text/html");
    expect(calls[1]?.path).toContain("title=Plan");
    expect(calls[1]?.path).toContain("visibility=private");

    const updated = await runRadiusArtifact(
      "rad-token",
      {
        action: "publish",
        slug: "plan-1",
        note: "v2",
        file: { bytes: html, name: "plan.html" },
      },
      { fetch: mockFetch },
    );
    expect(updated.ok).toBe(true);
    expect(calls[3]?.path).toBe("/v1/organizations/org-1/artifacts/plan-1/versions?note=v2");
  });

  it("orchestrates multi-file scratch create, upload, delete, and commit", async () => {
    const { calls, mockFetch } = mkFetch((method, url) => {
      if (method === "POST" && url.pathname === "/v1/organizations/org-1/artifacts") {
        return Response.json({
          ok: true,
          artifact: { id: "multi-1", slug: "multi-1" },
          scratch_id: "scr-1",
        });
      }
      if (method === "PUT" && url.pathname.includes("/scratch/scr-1/files/")) {
        return Response.json({ ok: true });
      }
      if (method === "DELETE" && url.pathname.includes("/scratch/scr-1/files/")) {
        return Response.json({ ok: true });
      }
      if (
        method === "POST" &&
        url.pathname === "/v1/organizations/org-1/artifacts/multi-1/scratch/scr-1/commit"
      ) {
        return Response.json({
          ok: true,
          artifact: { id: "multi-1", latest_version: 1 },
        });
      }
      return Response.json({ error: `unexpected ${method} ${url.pathname}` }, { status: 404 });
    });

    const result = await runRadiusArtifact(
      "rad-token",
      {
        action: "publish",
        title: "Multi",
        note: "initial",
        ttlSeconds: 3600,
        files: [
          { path: "index.html", bytes: new TextEncoder().encode("<!doctype html>") },
          { path: "assets/app.css", bytes: new TextEncoder().encode("body{}") },
        ],
        deletePaths: ["old.txt"],
      },
      { fetch: mockFetch },
    );
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.data["uploaded_files"]).toEqual(["index.html", "assets/app.css"]);
      expect(result.data["deleted_files"]).toEqual(["old.txt"]);
    }
    const cssPut = calls.find((c) => c.path.endsWith("/files/assets/app.css"));
    expect(cssPut?.headers.get("x-pi-content-type")).toBe("text/css");
    const commit = calls.find((c) => c.path.includes("/commit"));
    expect(commit?.path).toContain("ttl_seconds=3600");
    expect(JSON.parse(commit?.body ?? "{}")).toEqual({ note: "initial" });
  });

  it("reads artifact metadata, revision, and downloads entry file", async () => {
    const { mockFetch } = mkFetch((method, url) => {
      if (method === "GET" && url.pathname === "/v1/organizations/org-1/artifacts/doc-1") {
        return Response.json({ ok: true, artifact: { id: "doc-1", latest_version: 3 } });
      }
      if (
        method === "GET" &&
        url.pathname === "/v1/organizations/org-1/artifacts/doc-1/versions/3"
      ) {
        return Response.json({
          ok: true,
          version: { version: 3, entrypoint: "index.md", files: [{ path: "index.md" }] },
        });
      }
      if (
        method === "GET" &&
        url.pathname === "/v1/organizations/org-1/artifacts/doc-1/versions/3/files/index.md"
      ) {
        return new Response("# Hello Radius", { headers: { "content-type": "text/markdown" } });
      }
      return Response.json({ error: "not found" }, { status: 404 });
    });

    const result = await runRadiusArtifact(
      "rad-token",
      { action: "read", slug: "doc-1", includeContent: true },
      { fetch: mockFetch },
    );
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.file?.path).toBe("index.md");
      expect(new TextDecoder().decode(result.file?.bytes)).toBe("# Hello Radius");
    }
  });

  it("rejects redirects instead of leaking the bearer token", async () => {
    const { mockFetch } = mkFetch(
      () => new Response(null, { status: 302, headers: { location: "https://evil.example" } }),
    );
    const result = await runRadiusArtifact("rad-token", { action: "list" }, { fetch: mockFetch });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error).toContain("redirect");
    }
  });
});
