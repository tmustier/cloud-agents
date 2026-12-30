import type { AgentRow } from "../cloud/contract.ts";

/** The replies a person is likely to give to what the agent said last, if it is still what it said last. */
export function repliesTo(row: Pick<AgentRow, "status" | "replies" | "asks" | "pendingApprovals"> | undefined) {
	if (row === undefined || row.status === "running" || row.status === "waiting_approval") return [];
	return row.pendingApprovals > 0 || (row.asks ?? []).length > 0 ? [] : (row.replies ?? []);
}
