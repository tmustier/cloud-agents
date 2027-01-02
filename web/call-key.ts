import type { Approval } from "./api.ts";

export const callOf = ({ agentId, taskId, key }: Approval) => `${agentId}/${taskId}/${key}`;
