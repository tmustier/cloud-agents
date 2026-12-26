import { expect, it, vi } from "vite-plus/test";

vi.mock("cloudflare:workers", () => ({
  DurableObject: class {},
  WorkerEntrypoint: class {},
  exports: {},
}));
vi.mock("agents", () => ({ DurableObjectOAuthClientProvider: class {} }));
vi.mock("agents/mcp/client", () => ({ MCPClientManager: class {} }));
vi.mock("agents/harness/pi", () => ({ PiHarness: class {} }));
vi.mock("agents/lifecycle", () => ({ Lifecycle: class {}, LifecycleCapability: class {} }));

it("refuses to run an agent whose container is not bound", async () => {
  const { Agent } = await import("../src/agent.ts");
  expect(() => {
    Reflect.construct(Agent, [{ container: undefined }, {}]);
  }).toThrow("requires a bound container");
});
