import { expect, it } from "vite-plus/test";
import { Agent, fake } from "./node-worker.ts";

it("refuses to run an agent whose container is not bound", () => {
  const state = fake<DurableObjectState>({ container: undefined });
  expect(() => new Agent(state, fake<Env>({}))).toThrow("requires a bound container");
});
