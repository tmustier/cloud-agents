import { describe, expect, it } from "vite-plus/test";
import {
  controlNameForOwner,
  controlOwnerFromName,
  extractBearerToken,
  generateBearerToken,
  hashToken,
  normalizeOwnerId,
  timingSafeEqualStrings,
} from "../src/auth.ts";

describe("multi-user auth and tenant routing", () => {
  it("normalizes valid owner IDs and rejects invalid or reserved ones", () => {
    expect(normalizeOwnerId("  Alice.Smith ")).toBe("alice.smith");
    expect(normalizeOwnerId("bob_2")).toBe("bob_2");
    expect(() => normalizeOwnerId("control")).toThrow();
    expect(() => normalizeOwnerId("directory")).toThrow();
    expect(() => normalizeOwnerId("bad/owner")).toThrow();
    expect(() => normalizeOwnerId("")).toThrow();
  });

  it("maps the default owner to control and isolates additional owners", () => {
    expect(controlNameForOwner("ada", "ada")).toBe("control");
    expect(controlNameForOwner("alice", "ada")).toBe("owner:alice");
    expect(controlOwnerFromName("control", "ada")).toBe("ada");
    expect(controlOwnerFromName("owner:alice", "ada")).toBe("alice");
    expect(controlOwnerFromName(undefined, "ada")).toBe("ada");
  });

  it("hashes tokens deterministically and generates high-entropy prefixed tokens", async () => {
    const token = generateBearerToken("ca");
    expect(token.startsWith("ca_")).toBe(true);
    expect(token.length).toBe(3 + 48);
    const h1 = await hashToken(token);
    const h2 = await hashToken(token);
    expect(h1).toBe(h2);
    expect(h1).not.toBe(token);
    expect(h1.length).toBe(64);
  });

  it("extracts bearer tokens and compares strings in constant time", () => {
    expect(extractBearerToken("Bearer ca_abc123")).toBe("ca_abc123");
    expect(extractBearerToken("Basic xyz")).toBeUndefined();
    expect(extractBearerToken(null)).toBeUndefined();
    expect(timingSafeEqualStrings("abc", "abc")).toBe(true);
    expect(timingSafeEqualStrings("abc", "abd")).toBe(false);
    expect(timingSafeEqualStrings("abc", "abcd")).toBe(false);
  });
});
