import { landedOf, landingsOf } from "./agent-landing.ts";
import type { AgentRow } from "./agent-row.ts";
import { type AgentNode, familyOf, lastActive, treeOf } from "./agent-tree.ts";

export type AgentGroup = {
	readonly kind: "pinned" | "repository" | "shared" | "archived";
	/** Of a `repository` group; undefined for agents that started in none. */
	readonly repo?: string | undefined;
	readonly nodes: readonly AgentNode[];
	/** Those that are done or have been quiet, which stand apart at the end. */
	readonly resting: readonly AgentNode[];
};

/** What a family's row says of it before anything else; the first that holds. */
export type Mark = "needsYou" | "failed" | "working" | "unread" | "done" | "none";

// The owner's number: "maybe try 3 days".
const QUIET_MS = 3 * 24 * 3_600_000;

/**
 * Agents with the ones below them, each in a place its state doesn't change: pinned ones, then a group for each
 * repository, then those other members shared and archived ones. In a group, and among the repositories, the one the
 * person wrote to last is first, so only they move things.
 */
export function groupsOf(agents: readonly AgentRow[], now: number): AgentGroup[] {
	const nodes = treeOf(agents.filter((agent) => agent.archivedAt === undefined)).toSorted(
		(a, b) => lastAsked(b) - lastAsked(a),
	);
	const isPinned = (node: AgentNode) => familyOf(node).some((agent) => agent.pinned === true);
	const own = nodes.filter((node) => node.agent.access === undefined);
	const repositories = Map.groupBy(
		own.filter((node) => !isPinned(node)),
		(node) => node.agent.repo,
	);
	const group = (kind: AgentGroup["kind"], of: readonly AgentNode[], repo?: string): AgentGroup[] => {
		const canRest = kind === "repository" || kind === "shared";
		const resting = canRest ? of.filter((node) => isResting(node, now)) : [];
		return of.length === 0 ? [] : [{ kind, repo, nodes: of.filter((node) => !resting.includes(node)), resting }];
	};
	return [
		...group("pinned", own.filter(isPinned)),
		...[...repositories].flatMap(([repo, of]) => group("repository", of, repo)),
		...group(
			"shared",
			nodes.filter((node) => node.agent.access !== undefined),
		),
		...group("archived", treeOf(agents.filter((agent) => agent.archivedAt !== undefined))),
	];
}

const lastAsked = ({ agent }: AgentNode): number => agent.askedAt ?? agent.createdAt;

function isResting(node: AgentNode, now: number): boolean {
	const family = familyOf(node);
	const lastSeen = Math.max(lastActive(node), ...family.map((agent) => agent.seenAt ?? 0));
	const isQuiet = now - lastSeen > QUIET_MS;
	const mark = markOf(node);
	return mark === "done" || (isQuiet && (mark === "none" || (mark === "needsYou" && !waitsForApproval(node))));
}

const waitsForApproval = (node: AgentNode) => familyOf(node).some(({ needsYou }) => needsYou === "approval");

export function markOf(node: AgentNode): Mark {
	const family = familyOf(node);
	if (family.some(({ needsYou }) => needsYou === "question" || needsYou === "approval")) return "needsYou";
	if (family.some(({ needsYou }) => needsYou === "failure")) return "failed";
	if (family.some(({ status }) => status === "running")) return "working";
	if (family.some(({ unread }) => unread === true)) return "unread";
	return landedOf(landingsOf(family))?.over === true ? "done" : "none";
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
