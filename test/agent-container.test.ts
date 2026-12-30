import { expect, it } from "vite-plus/test";
import { Agent, fake, nodeState } from "./node-worker.ts";

it("refuses to run an agent whose container is not bound", () => {
  const state = fake<DurableObjectState>({ container: undefined });
  expect(() => new Agent(state, fake<Env>({}))).toThrow("requires a bound container");
});

it("has no backups to delete for an agent whose start was cut off", async () => {
  const agent = new Agent(nodeState("agent"), fake<Env>({}));
  expect(await agent.deleteBackups()).toBe(true);
});
