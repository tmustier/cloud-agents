import { describe, expect, it, vi } from "vite-plus/test";
import { CLOUDFLARE_PLACEHOLDER, hasCloudflarePlaceholder } from "../src/egress-policy";
import { parseTestCopy, putTestLogin } from "../src/test-copy";

function ask(url: string, method: string, headers: Record<string, string> = {}): boolean {
  return hasCloudflarePlaceholder(
    new Request(url, { method, headers: { authorization: CLOUDFLARE_PLACEHOLDER, ...headers } }),
  );
}

describe("test copies", () => {
  it("lends a sign-in only to a Worker named as a test copy", () => {
    expect(parseTestCopy("cloud-agents-test-list", { token: "t" })).toEqual({
      worker: "cloud-agents-test-list",
      token: "t",
    });
    expect(parseTestCopy("cloud-agents", { token: "t" })).toBeUndefined();
    expect(parseTestCopy("kb-mcp", { token: "t" })).toBeUndefined();
    expect(parseTestCopy("cloud-agents-test-a.evil.example", { token: "t" })).toBeUndefined();
    expect(parseTestCopy("cloud-agents-test-list", { token: "" })).toBeUndefined();
    expect(parseTestCopy("cloud-agents-test-list", "t")).toBeUndefined();
  });

  it("recognizes the placeholder only on non-browser requests to Cloudflare", () => {
    const scripts = "https://api.cloudflare.com/client/v4/accounts/a/workers/scripts";
    expect(ask(`${scripts}/cloud-agents-test-list`, "PUT")).toBe(true);
    expect(ask(`${scripts}/cloud-agents-test-list/secrets`, "PUT")).toBe(true);
    expect(
      ask(`${scripts}/cloud-agents-test-list`, "PUT", { authorization: "Bearer upload-jwt" }),
    ).toBe(false);
    expect(ask(`${scripts}/cloud-agents-test-list`, "PUT", { origin: "https://x.example" })).toBe(
      false,
    );
    expect(
      ask(
        "http://api.cloudflare.com/client/v4/accounts/a/workers/scripts/cloud-agents-test-x",
        "PUT",
      ),
    ).toBe(false);
    expect(ask("https://api.cloudflare.com.evil.example/client/v4/accounts/a", "GET")).toBe(false);
  });
});

describe("test copy sign-in", () => {
  it.each([
    { statuses: [404, 500, 200], expected: 200 },
    { statuses: [401], expected: 401 },
    { statuses: [404, 404, 404, 404, 503], expected: 503 },
  ])("returns $expected after $statuses", async ({ statuses, expected }) => {
    vi.useFakeTimers();
    const fetchCopy = vi.fn();
    for (const status of statuses) {
      fetchCopy.mockResolvedValueOnce(new Response(null, { status }));
    }
    vi.stubGlobal("fetch", fetchCopy);
    try {
      const url = new URL("https://copy.example/credentials/anthropic");
      const result = putTestLogin(url, "token", "{}");
      await vi.runAllTimersAsync();
      expect((await result).status).toBe(expected);
      expect(fetchCopy).toHaveBeenCalledTimes(statuses.length);
      expect(fetchCopy).toHaveBeenLastCalledWith(
        url,
        expect.objectContaining({ method: "PUT", body: "{}" }),
      );
    } finally {
      vi.useRealTimers();
      vi.unstubAllGlobals();
    }
  });
});
