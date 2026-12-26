import type { ScheduleRow } from "./schedule-label.ts";

/** An agent in the Worker's list (`GET /agents`). */
export type AgentRow = {
	readonly id: string;
	readonly owner?: string | undefined;
	readonly name: string;
	readonly task: string;
	readonly model: string;
	readonly status: string;
	/** What it does now, or how its last run ended. */
	readonly activity?: string | undefined;
	readonly parentId?: string | undefined;
	/** `start:<parent>:<callId>` when an `agent_start` call made it. */
	readonly requestId?: string | undefined;
	/** Where it works when that is no sandbox: `runner:<id>`. */
	readonly target?: string | undefined;
	/** The addresses on GitHub whose news wakes it. */
	readonly watches?: string[] | undefined;
	readonly schedules?: ScheduleRow[] | undefined;
	/** The web apps its owner may open. */
	readonly portals?: { readonly port: number; readonly title: string }[] | undefined;
	readonly pendingApprovals: number;
	readonly usageCost: number;
	readonly createdAt: number;
	readonly updatedAt: number;
	readonly archivedAt?: number | undefined;
	/** The GitHub repository it started in, `owner/name`. */
	readonly repo?: string | undefined;
	/** Its last run ended after its owner last looked. */
	readonly unread?: boolean | undefined;
	/** The newest entry of its last run, which `needsYou` and `replies` are about. */
	readonly saidThrough?: number | undefined;
	readonly needsYou?: "approval" | "question" | "failure" | undefined;
	/** Answers its owner is likely to give. */
	readonly replies?: readonly string[] | undefined;
	readonly pinned?: boolean | undefined;
};
