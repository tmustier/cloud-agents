import type { AgentRow } from "./agent-row.ts";
import { type AgentNode, familyOf, lastActive, treeOf } from "./agent-tree.ts";

export type AgentGroup = {
	readonly kind: "needsYou" | "pinned" | "atWork" | "project" | "shared" | "waiting" | "older" | "archived";
	/** Of a `project` group; undefined for agents in none. */
	readonly project?: AgentRow["project"];
	readonly nodes: readonly AgentNode[];
};

const BEFORE: readonly AgentGroup["kind"][] = ["needsYou", "pinned", "atWork"];
const AFTER: readonly AgentGroup["kind"][] = ["shared", "waiting", "older", "archived"];

// agent-default (not a user rule): 2026-12-26
const QUIET_MS = 7 * 24 * 3_600_000;

/**
 * Agents with the ones below them, last active first: those waiting for the person, pinned and at work; then a group for
 * each project; then those other members shared, those that only wait for a schedule or news, quiet ones and
 * archived ones.
 */
export function groupsOf(agents: readonly AgentRow[], now: number): AgentGroup[] {
	const groups = new Map<AgentGroup["kind"], AgentNode[]>();
	const projects = new Map<string | undefined, AgentNode[]>();
	for (const node of treeOf(agents.filter((agent) => agent.archivedAt === undefined))) {
		const kind = kindOf(node, now);
		if (kind === "project") add(projects, node.agent.project?.id, node);
		else add(groups, kind, node);
	}
	for (const node of treeOf(agents.filter((agent) => agent.archivedAt !== undefined))) add(groups, "archived", node);
	const some = (kind: AgentGroup["kind"]): AgentGroup[] => {
		const nodes = groups.get(kind);
		return nodes === undefined ? [] : [{ kind, nodes }];
	};
	return [
		...BEFORE.flatMap(some),
		...[...projects.values()].map((nodes) => ({ kind: "project" as const, project: nodes[0]?.agent.project, nodes })),
		...AFTER.flatMap(some),
	];
}

function add<K>(groups: Map<K, AgentNode[]>, key: K, node: AgentNode): void {
	groups.set(key, [...(groups.get(key) ?? []), node]);
}

function kindOf(node: AgentNode, now: number): AgentGroup["kind"] {
	const family = familyOf(node);
	if (node.agent.access !== undefined) return "shared";
	if (family.some((agent) => agent.needsYou !== undefined)) return "needsYou";
	if (family.some((agent) => agent.pinned === true)) return "pinned";
	if (family.some((agent) => agent.status === "running")) return "atWork";
	if (family.some(({ watches = [], schedules = [] }) => watches.length + schedules.length > 0)) return "waiting";
	const quiet = now - lastActive(node) > QUIET_MS && !family.some((agent) => agent.unread === true);
	return quiet ? "older" : "project";
}

/** The agents whose name, task, status line, project or repository holds every word of `search`. */
export function matching(agents: readonly AgentRow[], search: string): AgentRow[] {
	const words = search.toLowerCase().split(/\s+/);
	return agents
		.filter((agent) => {
			const text =
				`${agent.name} ${agent.task} ${agent.activity ?? ""} ${agent.project?.name ?? ""} ${agent.repo ?? ""}`.toLowerCase();
			return words.every((word) => text.includes(word));
		})
		.toSorted((a, b) => b.updatedAt - a.updatedAt);
}
