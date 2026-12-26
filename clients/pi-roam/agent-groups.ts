import { landedOf, landingsOf } from "./agent-landing.ts";
import type { AgentRow } from "./agent-row.ts";
import { type AgentNode, familyOf, lastActive, treeOf } from "./agent-tree.ts";

export type AgentGroup = {
	readonly kind:
		| "needsYou"
		| "pinned"
		| "atWork"
		| "repository"
		| "shared"
		| "waiting"
		| "done"
		| "older"
		| "archived";
	/** Of a `repository` group; undefined for agents that started in none. */
	readonly repo?: string | undefined;
	readonly nodes: readonly AgentNode[];
};

const BEFORE: readonly AgentGroup["kind"][] = ["needsYou", "pinned", "atWork"];
const AFTER: readonly AgentGroup["kind"][] = ["shared", "waiting", "done", "older", "archived"];

// The owner's number: "maybe try 3 days".
const QUIET_MS = 3 * 24 * 3_600_000;

/**
 * Agents with the ones below them, last active first: those waiting for the person, pinned and at work; then a group for
 * each repository; then those other members shared, those that only wait for a schedule or news, those whose branches
 * are all as far as they can get, quiet ones and archived ones. A question or failure the person saw and left for
 * three days no longer counts as waiting for them.
 */
export function groupsOf(agents: readonly AgentRow[], now: number): AgentGroup[] {
	const groups = new Map<AgentGroup["kind"], AgentNode[]>();
	const repositories = new Map<string | undefined, AgentNode[]>();
	for (const node of treeOf(agents.filter((agent) => agent.archivedAt === undefined))) {
		const kind = kindOf(node, now);
		if (kind === "repository") add(repositories, node.agent.repo, node);
		else add(groups, kind, node);
	}
	for (const node of treeOf(agents.filter((agent) => agent.archivedAt !== undefined))) add(groups, "archived", node);
	const some = (kind: AgentGroup["kind"]): AgentGroup[] => {
		const nodes = groups.get(kind);
		return nodes === undefined ? [] : [{ kind, nodes }];
	};
	return [
		...BEFORE.flatMap(some),
		...[...repositories].map(([repo, nodes]) => ({ kind: "repository" as const, repo, nodes })),
		...AFTER.flatMap(some),
	];
}

function add<K>(groups: Map<K, AgentNode[]>, key: K, node: AgentNode): void {
	groups.set(key, [...(groups.get(key) ?? []), node]);
}

function kindOf(node: AgentNode, now: number): AgentGroup["kind"] {
	const family = familyOf(node);
	if (node.agent.access !== undefined) return "shared";
	const lastSeen = Math.max(lastActive(node), ...family.map((agent) => agent.seenAt ?? 0));
	const quiet = now - lastSeen > QUIET_MS && !family.some((agent) => agent.unread === true);
	if (family.some(({ needsYou }) => needsYou === "approval" || (needsYou !== undefined && !quiet))) return "needsYou";
	if (family.some((agent) => agent.pinned === true)) return "pinned";
	if (family.some((agent) => agent.status === "running")) return "atWork";
	if (family.some(({ watches = [], schedules = [] }) => watches.length + schedules.length > 0)) return "waiting";
	if (landedOf(landingsOf(family))?.over === true) return "done";
	return quiet ? "older" : "repository";
}

/** Repositories by name, with their owner where two share one. */
export function repositoryNames(agents: readonly AgentRow[]): ReadonlyMap<string, string> {
	const repos = [...new Set(agents.flatMap(({ repo }) => (repo === undefined ? [] : [repo])))];
	const nameOf = (repo: string) => repo.slice(repo.indexOf("/") + 1);
	return new Map(
		repos.map((repo) => [
			repo,
			repos.some((other) => other !== repo && nameOf(other) === nameOf(repo)) ? repo : nameOf(repo),
		]),
	);
}

/** The agents whose name, task, status line or repository holds every word of `search`. */
export function matching(agents: readonly AgentRow[], search: string): AgentRow[] {
	const words = search.toLowerCase().split(/\s+/);
	return agents
		.filter((agent) => {
			const text = `${agent.name} ${agent.task} ${agent.activity ?? ""} ${agent.repo ?? ""}`.toLowerCase();
			return words.every((word) => text.includes(word));
		})
		.toSorted((a, b) => b.updatedAt - a.updatedAt);
}
