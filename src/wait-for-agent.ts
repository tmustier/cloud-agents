import { exports } from "cloudflare:workers";
import type { Agent } from "./agent";
import { endedWithItsObject } from "./read-again";

export async function waitForAgent(
  agent: DurableObjectStub<Agent>,
  id: string,
  operationId: string,
  timeoutMs: number,
) {
  const deadline = Date.now() + timeoutMs;
  try {
    return await agent.wait(operationId, timeoutMs);
  } catch (error) {
    if (!endedWithItsObject(error)) {
      throw error;
    }
    // agent-default (not a user rule): 2026-12-31 — asked once more, for what is left of the time.
    return exports.Agent.getByName(id).wait(operationId, Math.max(0, deadline - Date.now()));
  }
}
