import { signOf } from "./agent-groups.ts";
import type { AgentRow } from "./agent-row.ts";
import { type AgentNode, familyOf, treeOf } from "./agent-tree.ts";
import { isPutOff } from "./later.ts";
import { isMissed, type ScheduleRow } from "./schedule-label.ts";

/**
 * The run that a family missed, which nobody but its owner can see to. A script that failed is its agent's to mend:
 * that wakes it, and it asks when it can't.
 */
export function missedIn(node: AgentNode, now: number): { agent: AgentRow; schedule: ScheduleRow } | undefined {
	for (const agent of familyOf(node)) {
		const schedule = agent.schedules?.find((row) => isMissed(row, now));
		if (schedule !== undefined) {
			return { agent, schedule };
		}
	}
	return undefined;
}

/** Whether it is its owner's move. */
export function needsOwner(node: AgentNode, now: number): boolean {
	const sign = signOf(node);
	return sign === "needsYou" || sign === "failed" || missedIn(node, now) !== undefined;
}

/** How many of a person's own agents need them, each counted once with those below it, as the page lists them. */
export function countNeeding(agents: readonly AgentRow[], now: number): number {
	return treeOf(agents.filter(({ archivedAt }) => archivedAt === undefined)).filter(
		(node) =>
			node.agent.access === undefined && !isPutOff(node.agent, familyOf(node), now) && needsOwner(node, now),
	).length;
}
