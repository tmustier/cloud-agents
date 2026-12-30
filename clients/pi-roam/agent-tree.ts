import type { AgentRow } from "./agent-row.ts";

export type AgentNode = { readonly agent: AgentRow; readonly children: readonly AgentNode[] };

/** Agents under the agent that started them: last active first at the top, children in the order they started. */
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
	const tree = roots.map(node);
	for (const agent of agents) if (!visited.has(agent.id)) tree.push(node(agent));
	return tree.toSorted((a, b) => lastActive(b) - lastActive(a));
}

/** When `node` or an agent below it last did something. */
export function lastActive(node: AgentNode): number {
	return Math.max(...familyOf(node).map((agent) => agent.updatedAt));
}

const parentsIn = new WeakMap<readonly AgentRow[], ReadonlyMap<string, string | undefined>>();

/** By the list it was read from, as a list is asked about each of its agents in turn, and is not changed once made. */
function parentsOf(agents: readonly AgentRow[]): ReadonlyMap<string, string | undefined> {
	const read = parentsIn.get(agents);
	if (read !== undefined) return read;
	const parents = new Map(agents.map((agent) => [agent.id, agent.parentId]));
	parentsIn.set(agents, parents);
	return parents;
}

/** The agents above `id`, nearest first. */
export function ancestorsOf(agents: readonly AgentRow[], id: string): string[] {
	const parents = parentsOf(agents);
	const above: string[] = [];
	let next = parents.get(id);
	while (next !== undefined && next !== id && parents.has(next) && !above.includes(next)) {
		above.push(next);
		next = parents.get(next);
	}
	return above;
}

/** `node`'s agent and every agent below it. */
export function familyOf(node: AgentNode): AgentRow[] {
	return [node.agent, ...node.children.flatMap(familyOf)];
}

/**
 * Whether an agent another one started still has something to do or to say. One that is not has handed its result to
 * the agent that started it, and is of no more interest to a person who never wrote to it.
 */
export function isInPlay(
	agent: Pick<
		AgentRow,
		"status" | "pendingApprovals" | "needsYou" | "unread" | "pinned" | "later" | "askedAt" | "watches" | "schedules"
	>,
): boolean {
	return (
		agent.status === "running" ||
		agent.status === "waiting_approval" ||
		agent.pendingApprovals > 0 ||
		agent.needsYou !== undefined ||
		agent.unread === true ||
		agent.pinned === true ||
		agent.later !== undefined ||
		(agent.askedAt ?? 0) > 0 ||
		(agent.watches ?? []).length + (agent.schedules ?? []).length > 0
	);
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
