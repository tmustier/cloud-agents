import { describe, expect, it } from "vite-plus/test";
import { CLOUDFLARE_PLACEHOLDER, wantsCloudflareLogin } from "../src/egress-policy";
import { parseTestCopy } from "../src/test-copy";

function ask(url: string, method: string, headers: Record<string, string> = {}): boolean {
  return wantsCloudflareLogin(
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

  it("puts the Cloudflare login only where the sandbox left the placeholder, and only for test copies", () => {
    const scripts = "https://api.cloudflare.com/client/v4/accounts/a/workers/scripts";
    expect(ask(`${scripts}/cloud-agents-test-list`, "PUT")).toBe(true);
    expect(ask(`${scripts}/cloud-agents-test-list/secrets`, "PUT")).toBe(true);
    expect(ask(`${scripts}/cloud-agents`, "GET")).toBe(true);
    expect(ask(`${scripts}/cloud-agents`, "PUT")).toBe(false);
    expect(ask(`${scripts}/cloud-agents/secrets`, "PUT")).toBe(false);
    expect(ask(`${scripts}/kb-mcp`, "DELETE")).toBe(false);
    expect(
      ask("https://api.cloudflare.com/client/v4/accounts/a/workers/services/cloud-agents", "PATCH"),
    ).toBe(false);
    expect(ask("https://api.cloudflare.com/client/v4/accounts/a/workers/domains", "PUT")).toBe(
      false,
    );
    expect(
      ask("https://api.cloudflare.com/client/v4/accounts/a/containers/applications", "POST"),
    ).toBe(true);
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
