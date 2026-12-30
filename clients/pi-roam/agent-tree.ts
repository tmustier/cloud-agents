import type { AgentRow } from "./agent-row.ts";

export type AgentNode = { readonly agent: AgentRow; readonly children: readonly AgentNode[] };

const nodes = new WeakMap<AgentRow, AgentNode>();

function withChildren(agent: AgentRow, children: readonly AgentNode[]): AgentNode {
	const before = nodes.get(agent);
	if (
		before &&
		before.children.length === children.length &&
		children.every((child, i) => before.children[i] === child)
	)
		return before;
	const next = { agent, children };
	nodes.set(agent, next);
	return next;
}

/** Agents under the agent that started them: last active first at the top, children in the order they started. */
export function treeOf(agents: readonly AgentRow[]): AgentNode[] {
	const known = new Set(agents.map((agent) => agent.id));
	const children = new Map<string, AgentRow[]>();
	const roots: AgentRow[] = [];
	for (const agent of agents) {
		const parent = agent.parentId;
		if (parent === undefined || parent === agent.id || !known.has(parent)) roots.push(agent);
		else {
			const siblings = children.get(parent);
			if (siblings === undefined) children.set(parent, [agent]);
			else siblings.push(agent);
		}
	}
	const visited = new Set<string>();
	const node = (agent: AgentRow): AgentNode => {
		visited.add(agent.id);
		const own = children.get(agent.id);
		if (own === undefined) return withChildren(agent, []);
		const below: AgentNode[] = [];
		for (const child of own.sort((a, b) => a.createdAt - b.createdAt)) {
			if (!visited.has(child.id)) below.push(node(child));
		}
		return withChildren(agent, below);
	};
	const tree = roots.map(node);
	for (const agent of agents) if (!visited.has(agent.id)) tree.push(node(agent));
	return tree.toSorted((a, b) => lastActive(b) - lastActive(a));
}

const current = new WeakMap<readonly AgentRow[], readonly AgentNode[]>();

/** Families as the page and its badge count them, apart from the Archive. */
export function currentTrees(agents: readonly AgentRow[]): readonly AgentNode[] {
	const found = current.get(agents);
	if (found !== undefined) return found;
	const trees = treeOf(agents.filter(({ archivedAt }) => archivedAt === undefined));
	current.set(agents, trees);
	return trees;
}

const active = new WeakMap<AgentNode, number>();

/** When `node` or an agent below it last did something. */
export function lastActive(node: AgentNode): number {
	const last = active.get(node);
	if (last !== undefined) return last;
	const at = node.children.reduce((latest, child) => Math.max(latest, lastActive(child)), node.agent.updatedAt);
	active.set(node, at);
	return at;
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

const families = new WeakMap<AgentNode, readonly AgentRow[]>();

/** `node`'s agent and every agent below it. */
export function familyOf(node: AgentNode): readonly AgentRow[] {
	const found = families.get(node);
	if (found !== undefined) return found;
	const family: AgentRow[] = [];
	const visit = (one: AgentNode) => {
		family.push(one.agent);
		one.children.forEach(visit);
	};
	visit(node);
	families.set(node, family);
	return family;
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

const busyIn = new WeakMap<readonly AgentRow[], ReadonlySet<string>>();

/** Whether `id` and every agent below it have finished, so the Worker lets them be archived. */
export function canArchive(agents: readonly AgentRow[], id: string): boolean {
	let busy = busyIn.get(agents);
	if (busy === undefined) {
		const found = new Set<string>();
		for (const agent of agents) {
			if (agent.status === "running" || agent.status === "waiting_approval" || agent.pendingApprovals > 0) {
				found.add(agent.id);
				for (const parent of ancestorsOf(agents, agent.id)) found.add(parent);
			}
		}
		busyIn.set(agents, found);
		busy = found;
	}
	return !busy.has(id);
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
