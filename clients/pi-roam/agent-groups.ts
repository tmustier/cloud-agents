import type { AgentRow } from "./agent-row.ts";
import { type AgentNode, markOf, treeOf } from "./agent-tree.ts";

export type GroupKey = "needsYou" | "atWork" | "today" | "yesterday" | "thisWeek" | "older";
export type AgentGroup = { readonly key: GroupKey; readonly nodes: readonly AgentNode[] };

const ORDER: readonly GroupKey[] = ["needsYou", "atWork", "today", "yesterday", "thisWeek", "older"];

/** Agents with the ones below them: those waiting for the person, those at work, the rest by the day they started. */
export function groupsOf(agents: readonly AgentRow[], now: number): AgentGroup[] {
	const groups = new Map<GroupKey, AgentNode[]>();
	for (const node of treeOf(agents)) {
		const key = groupOf(node, now);
		groups.set(key, [...(groups.get(key) ?? []), node]);
	}
	return ORDER.flatMap((key) => {
		const nodes = groups.get(key);
		return nodes === undefined ? [] : [{ key, nodes }];
	});
}

function groupOf(node: AgentNode, now: number): GroupKey {
	const mark = markOf(node, true).kind;
	if (mark === "approval") return "needsYou";
	if (mark === "running") return "atWork";
	const midnight = new Date(now);
	midnight.setHours(0, 0, 0, 0);
	const daysBack = (days: number) => new Date(midnight).setDate(midnight.getDate() - days);
	const { createdAt } = node.agent;
	if (createdAt >= midnight.getTime()) return "today";
	if (createdAt >= daysBack(1)) return "yesterday";
	return createdAt >= daysBack(7) ? "thisWeek" : "older";
}

/** The agents whose name or task holds every word of `search`. */
export function matching(agents: readonly AgentRow[], search: string): AgentRow[] {
	const words = search.toLowerCase().split(/\s+/);
	return agents
		.filter((agent) => {
			const text = `${agent.name} ${agent.task}`.toLowerCase();
			return words.every((word) => text.includes(word));
		})
		.toSorted((a, b) => b.createdAt - a.createdAt);
}
