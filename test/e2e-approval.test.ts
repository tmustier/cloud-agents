import { expect, it } from "vite-plus/test";
import { pendingSecret } from "./e2e-approval.ts";

it.each(["type_secret", "keep_secret"] as const)(
  "%s waits for this run's agent when an earlier one discovers the new secret first",
  (tool) => {
    const secret = "E2E_NEW";
    const request = { tool, secret };
    const previous = {
      agentId: "previous",
      taskId: "old-call",
      tool,
      key: "same-arguments",
      arguments: { site: "localhost", [tool === "type_secret" ? "secret" : "name"]: secret },
    };
    const current = { ...previous, agentId: "current", taskId: "new-call" };
    expect(pendingSecret([previous], current.agentId, request)).toBeUndefined();
    expect(pendingSecret([previous, current], current.agentId, request)).toEqual(current);
  },
);
