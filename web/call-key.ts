import type { Approval } from "./api.ts";

/** What tells one call that waits for a yes from all others. */
export const callOf = ({ agentId, taskId, key }: Approval) => `${agentId}/${taskId}/${key}`;
