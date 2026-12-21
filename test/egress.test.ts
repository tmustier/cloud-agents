import { describe, expect, it } from "vite-plus/test";
import {
  isDomainAllowed,
  matchDomainPattern,
  normalizeAllowedDomains,
  resolveChildAllowedDomains,
  sanitizeEgressPath,
} from "../src/egress-policy.ts";

describe("egress allowlist policy", () => {
  it("normalizes and deduplicates valid domain patterns", () => {
    expect(
      normalizeAllowedDomains(["  GitHub.com. ", "*.npmjs.org", "github.com", "api.github.com"]),
    ).toEqual(["github.com", "*.npmjs.org", "api.github.com"]);
    expect(normalizeAllowedDomains([])).toEqual([]);
  });

  it("rejects malformed domain patterns", () => {
    expect(() => normalizeAllowedDomains(["https://github.com"])).toThrow();
    expect(() => normalizeAllowedDomains(["github.com/foo"])).toThrow();
    expect(() => normalizeAllowedDomains(["foo.*.com"])).toThrow();
    expect(() => normalizeAllowedDomains([""])).toThrow();
  });

  it("matches exact hosts and subdomain wildcards without suffix confusion", () => {
    expect(matchDomainPattern("github.com", "github.com")).toBe(true);
    expect(matchDomainPattern("GITHUB.COM.", "github.com")).toBe(true);
    expect(matchDomainPattern("api.github.com", "github.com")).toBe(false);
    expect(matchDomainPattern("api.github.com", "*.github.com")).toBe(true);
    expect(matchDomainPattern("a.b.github.com", "*.github.com")).toBe(true);
    expect(matchDomainPattern("github.com", "*.github.com")).toBe(false);
    expect(matchDomainPattern("evilgithub.com", "*.github.com")).toBe(false);
    expect(matchDomainPattern("anything.example", "*")).toBe(true);
  });

  it("treats undefined as unrestricted and empty array as deny-all", () => {
    expect(isDomainAllowed("example.com", undefined)).toBe(true);
    expect(isDomainAllowed("example.com", [])).toBe(false);
    expect(isDomainAllowed("api.github.com", ["github.com", "api.github.com"])).toBe(true);
    expect(isDomainAllowed("evil.com", ["github.com", "api.github.com"])).toBe(false);
  });

  it("prevents child agents from widening a parent allowlist", () => {
    expect(resolveChildAllowedDomains(undefined, undefined)).toBeUndefined();
    expect(resolveChildAllowedDomains(undefined, ["github.com"])).toEqual(["github.com"]);
    expect(resolveChildAllowedDomains(["github.com", "*.npmjs.org"], undefined)).toEqual([
      "github.com",
      "*.npmjs.org",
    ]);
    expect(
      resolveChildAllowedDomains(["github.com", "*.npmjs.org"], ["registry.npmjs.org"]),
    ).toEqual(["registry.npmjs.org"]);
    expect(resolveChildAllowedDomains(["*.npmjs.org"], ["*.sub.npmjs.org"])).toEqual([
      "*.sub.npmjs.org",
    ]);
    expect(() => resolveChildAllowedDomains(["github.com"], ["github.com", "evil.com"])).toThrow(
      /not permitted by parent/,
    );
    expect(() => resolveChildAllowedDomains([], ["github.com"])).toThrow(/not permitted by parent/);
  });

  it("strips query parameters from logged paths", () => {
    expect(sanitizeEgressPath(new URL("https://api.github.com/repos/a/b?token=secret"))).toBe(
      "/repos/a/b",
    );
  });
});
