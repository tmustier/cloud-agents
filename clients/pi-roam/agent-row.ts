import type { ScheduleRow } from "./schedule-label.ts";

/** An agent in the Worker's list (`GET /agents`). */
export type AgentRow = {
	readonly id: string;
	readonly owner?: string | undefined;
	readonly name: string;
	readonly task: string;
	readonly model: string;
	readonly status: string;
	readonly activity?: string | undefined;
	readonly parentId?: string | undefined;
	/** Where it works when that is no sandbox: `runner:<id>`. */
	readonly target?: string | undefined;
	/** The addresses on GitHub whose news wakes it. */
	readonly watches?: string[] | undefined;
	readonly schedules?: ScheduleRow[] | undefined;
	readonly pendingApprovals: number;
	readonly usageCost: number;
	readonly createdAt: number;
	readonly updatedAt: number;
	readonly archivedAt?: number | undefined;
};
