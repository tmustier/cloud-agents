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
 * Agents with the ones below them, each in a group its state doesn't change: pinned ones, then one for each repository,
 * then those other members shared and archived ones. In a group those that need the person come first, then unread ones,
 * those at work and the rest; among equals, as among the repositories, the one the person wrote to last. The `held`
 * one goes no further down than it was.
 */
export function groupsOf(agents: readonly AgentRow[], now: number, held?: Held): AgentGroup[] {
	const byAsked = treeOf(agents.filter((agent) => agent.archivedAt === undefined)).toSorted(
		(a, b) => lastAsked(b) - lastAsked(a),
	);
	const nodes = byAsked.toSorted((a, b) => placeOf(a, held) - placeOf(b, held));
	const isPinned = (node: AgentNode) => familyOf(node).some((agent) => agent.pinned === true);
	const own = nodes.filter((node) => node.agent.access === undefined);
	const loose = own.filter((node) => !isPinned(node));
	const repositories = new Set(byAsked.filter((node) => loose.includes(node)).map((node) => node.agent.repo));
	const group = (kind: AgentGroup["kind"], of: readonly AgentNode[], repo?: string): AgentGroup[] => {
		const canRest = kind === "repository" || kind === "shared";
		const resting = canRest ? of.filter((node) => held?.id !== node.agent.id && isResting(node, now)) : [];
		return of.length === 0 ? [] : [{ kind, repo, nodes: of.filter((node) => !resting.includes(node)), resting }];
	};
	return [
		...group("pinned", own.filter(isPinned)),
		...[...repositories].flatMap((repo) =>
			group(
				"repository",
				loose.filter((node) => node.agent.repo === repo),
				repo,
			),
		),
		...group(
			"shared",
			nodes.filter((node) => node.agent.access !== undefined),
		),
		...group("archived", treeOf(agents.filter((agent) => agent.archivedAt !== undefined))),
	];
}

const PLACES: readonly (readonly Mark[])[] = [["needsYou", "failed"], ["unread"], ["working"]];

/** An agent on screen and the place it had when it was opened, so that reading it doesn't move it away. */
export type Held = { readonly id: string; readonly place: number };

export function hold(agents: readonly AgentRow[], id: string): Held | undefined {
	const node = treeOf(agents.filter((agent) => agent.archivedAt === undefined)).find((one) => one.agent.id === id);
	return node && { id, place: placeOf(node) };
}

function placeOf(node: AgentNode, held?: Held): number {
	const mark = markOf(node);
	const found = PLACES.findIndex((marks) => marks.includes(mark));
	const place = found === -1 ? PLACES.length : found;
	return held?.id === node.agent.id ? Math.min(place, held.place) : place;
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
	const waits = family.some(({ watches = [], schedules = [] }) => watches.length + schedules.length > 0);
	return !waits && landedOf(landingsOf(family))?.over === true ? "done" : "none";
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
