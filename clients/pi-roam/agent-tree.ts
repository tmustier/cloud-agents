import type { AgentRow } from "./agent-row.ts";

export type AgentNode = { readonly agent: AgentRow; readonly children: readonly AgentNode[] };

/** Agents under the agent that started them: newest first at the top, children in the order they started. */
export function treeOf(agents: readonly AgentRow[]): AgentNode[] {
	const known = new Set(agents.map((agent) => agent.id));
	const children = new Map<string, AgentRow[]>();
	const roots: AgentRow[] = [];
	for (const agent of agents) {
		const parent = agent.parentId;
		if (parent === undefined || parent === agent.id || !known.has(parent)) roots.push(agent);
		else children.set(parent, [...(children.get(parent) ?? []), agent]);
	}
	const visited = new Set<string>();
	const node = (agent: AgentRow): AgentNode => {
		visited.add(agent.id);
		const own = (children.get(agent.id) ?? []).toSorted((a, b) => a.createdAt - b.createdAt);
		return { agent, children: own.flatMap((child) => (visited.has(child.id) ? [] : [node(child)])) };
	};
	const tree = roots.toSorted((a, b) => b.createdAt - a.createdAt).map(node);
	for (const agent of agents) if (!visited.has(agent.id)) tree.push(node(agent));
	return tree;
}

/** The agents above `id`, nearest first. */
export function ancestorsOf(agents: readonly AgentRow[], id: string): string[] {
	const parents = new Map(agents.map((agent) => [agent.id, agent.parentId]));
	const above: string[] = [];
	let next = parents.get(id);
	while (next !== undefined && next !== id && parents.has(next) && !above.includes(next)) {
		above.push(next);
		next = parents.get(next);
	}
	return above;
}

export type Mark =
	| { readonly kind: "approval"; readonly count: number }
	| { readonly kind: "running" }
	| { readonly kind: "failed" }
	| { readonly kind: "watching" }
	| { readonly kind: "scheduled" }
	| { readonly kind: "none" };

/** What a row signals; a folded one also speaks for the agents hidden below it. */
export function markOf(node: AgentNode, folded: boolean): Mark {
	const shown = folded ? family(node) : [node.agent];
	const count = shown.reduce((sum, agent) => sum + agent.pendingApprovals, 0);
	if (count > 0) return { kind: "approval", count };
	if (shown.some((agent) => agent.status === "running")) return { kind: "running" };
	if (shown.some((agent) => agent.status === "failed")) return { kind: "failed" };
	if (shown.some(({ schedules = [] }) => schedules.length > 0)) return { kind: "scheduled" };
	return shown.some(({ watches = [] }) => watches.length > 0) ? { kind: "watching" } : { kind: "none" };
}

function family(node: AgentNode): AgentRow[] {
	return [node.agent, ...node.children.flatMap(family)];
}

/** Whether `id` and every agent below it have finished, so the Worker lets them be archived. */
export function canArchive(agents: readonly AgentRow[], id: string): boolean {
	return agents.every((agent) => {
		const busy = agent.status === "running" || agent.status === "waiting_approval" || agent.pendingApprovals > 0;
		return !busy || (agent.id !== id && !ancestorsOf(agents, agent.id).includes(id));
	});
}

/** `agents` with `live` telling whether one of them runs, ahead of the list's next refresh. */
export function withLive(
	agents: readonly AgentRow[],
	live: { readonly id: string; readonly busy: boolean } | undefined,
): readonly AgentRow[] {
	if (live === undefined) return agents;
	return agents.map((agent) =>
		agent.id === live.id && (agent.status === "running" || agent.status === "idle")
			? { ...agent, status: live.busy ? "running" : "idle" }
			: agent,
	);
}

/** Whether Pi shows an agent as a session of its own. */
export const isSession = ({ archivedAt, target }: AgentRow): boolean =>
	archivedAt === undefined && target?.startsWith("runner:") !== true;
