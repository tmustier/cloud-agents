import { describe, expect, it, vi } from "vite-plus/test";
import { routeToOwner } from "../src/webhook-routing.ts";

describe("external webhook routing", () => {
  it.each(["%", "bad%2Fname", "control", "Alice", "%20alice", "a".repeat(33)])(
    "rejects %s before lookup or delivery",
    async (segment) => {
      const lookup = vi.fn(async () => undefined);
      const deliver = vi.fn(async () => new Response());
      expect((await routeToOwner(segment, "admin", lookup, deliver)).status).toBe(401);
      expect(lookup).not.toHaveBeenCalled();
      expect(deliver).not.toHaveBeenCalled();
    },
  );

  it.each([undefined, { owner: "alice", disabledAt: 0 }])(
    "keeps unknown and disabled owners out of per-owner storage",
    async (user) => {
      const deliver = vi.fn(async () => new Response());
      expect((await routeToOwner("alice", "admin", async () => user, deliver)).status).toBe(401);
      expect(deliver).not.toHaveBeenCalled();
    },
  );

  it("passes the exact deployment owner and active members to provider authentication", async () => {
    const lookup = vi.fn(async (owner: string) => ({ owner }));
    const rejection = new Response(null, { status: 401 });
    const deliver = vi.fn(async () => rejection);
    expect(await routeToOwner("admin", "admin", lookup, deliver)).toBe(rejection);
    expect(lookup).not.toHaveBeenCalled();
    expect(deliver).toHaveBeenCalledWith("admin");
    expect(await routeToOwner("alice%2Esmith", "admin", lookup, deliver)).toBe(rejection);
    expect(lookup).toHaveBeenCalledWith("alice.smith");
    expect(deliver).toHaveBeenCalledWith("alice.smith");
  });
});
