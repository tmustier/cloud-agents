import { landedOf, landingsOf } from "./agent-landing.ts";
import type { AgentRow } from "./agent-row.ts";
import { type AgentNode, familyOf, lastActive, pinPlace, treeOf } from "./agent-tree.ts";
import { awaitedBy } from "./awaited.ts";
import { isPutOff } from "./later.ts";

export type AgentGroup = {
	readonly kind: "pinned" | "project" | "shared" | "archived";
	/** Of a `project` group; undefined for agents in none. */
	readonly project?: AgentRow["project"];
	readonly nodes: readonly AgentNode[];
	/** Those that are done, have been quiet, or will be until a schedule that is far off, which stand apart at the end. */
	readonly resting: readonly AgentNode[];
};

/** What a family's row says of it before anything else; the first that holds. */
export type Mark = "needsYou" | "failed" | "working" | "retrying" | "unread" | "waiting" | "done" | "none";

// The owner's number: "maybe try 3 days".
const QUIET_MS = 3 * 24 * 3_600_000;

/**
 * Agents with the ones below them, each in a group its state doesn't change: pinned ones, then one for each project,
 * then those other members shared and archived ones. In a group those that need the person come first, then unread ones,
 * those at work or waiting to go on, and the rest; among equals, as among the projects, the one the person wrote to
 * last. The `held` one goes no further down than it was.
 */
export function groupsOf(agents: readonly AgentRow[], now: number, held?: Held): AgentGroup[] {
	const byAsked = treeOf(agents.filter((agent) => agent.archivedAt === undefined)).toSorted(
		(a, b) => lastAsked(b) - lastAsked(a),
	);
	const nodes = byAsked.toSorted((a, b) => placeOf(a, held) - placeOf(b, held));
	const isPinned = (node: AgentNode) => familyOf(node).some((agent) => agent.pinned === true);
	const own = nodes.filter((node) => node.agent.access === undefined);
	const loose = own.filter((node) => !isPinned(node));
	const projects = new Set(byAsked.filter((node) => loose.includes(node)).map((node) => node.agent.project?.id));
	const group = (kind: AgentGroup["kind"], of: readonly AgentNode[]): AgentGroup[] => {
		const canRest = kind === "project" || kind === "shared";
		const project = kind === "project" ? of[0]?.agent.project : undefined;
		const resting = canRest ? of.filter((node) => held?.id !== node.agent.id && isResting(node, now)) : [];
		return of.length === 0 ? [] : [{ kind, project, nodes: of.filter((node) => !resting.includes(node)), resting }];
	};
	return [
		...group(
			"pinned",
			own.filter(isPinned).toSorted((a, b) => pinPlace(a) - pinPlace(b) || 0),
		),
		...[...projects].flatMap((id) =>
			group(
				"project",
				loose.filter((node) => node.agent.project?.id === id),
			),
		),
		...group(
			"shared",
			nodes.filter((node) => node.agent.access !== undefined),
		),
		...group("archived", treeOf(agents.filter((agent) => agent.archivedAt !== undefined))),
	];
}

const PLACES: readonly (readonly Mark[])[] = [["needsYou", "failed"], ["unread"], ["working", "retrying", "waiting"]];

/** An agent on screen and the place it had when it was opened, so that reading it doesn't move it away. */
export type Held = { readonly id: string; readonly place: number };

export function hold(agents: readonly AgentRow[], id: string): Held | undefined {
	const node = treeOf(agents.filter((agent) => agent.archivedAt === undefined)).find((one) => one.agent.id === id);
	return node && { id, place: placeOf(node) };
}

function placeOf(node: AgentNode, held?: Held): number {
	const mark = signOf(node);
	const found = PLACES.findIndex((marks) => marks.includes(mark));
	const place = found === -1 ? PLACES.length : found;
	return held?.id === node.agent.id ? Math.min(place, held.place) : place;
}

const lastAsked = ({ agent }: AgentNode): number => agent.askedAt ?? agent.createdAt;

function isResting(node: AgentNode, now: number): boolean {
	const family = familyOf(node);
	if (isPutOff(node.agent, family, now)) return true;
	const lastSeen = Math.max(lastActive(node), ...family.map((agent) => agent.seenAt ?? 0));
	const isQuiet = now - lastSeen > QUIET_MS;
	const mark = signOf(node);
	if (mark === "none" || mark === "waiting") return isQuiet || sleepsLong(family, now);
	return mark === "done";
}

/** Whether a family will be quiet for sure: it watches nothing, and its next schedule is further off than makes one quiet. */
function sleepsLong(family: readonly AgentRow[], now: number): boolean {
	const isWatching = family.some(({ watches = [] }) => watches.length > 0);
	const due = family.flatMap(({ schedules = [] }) => schedules.map(({ nextAt }) => nextAt));
	return !isWatching && due.length > 0 && Math.min(...due) - now > QUIET_MS;
}

const marks = new WeakMap<AgentNode, Mark>();

export function signOf(node: AgentNode): Mark {
	const found = marks.get(node);
	if (found !== undefined) return found;
	const mark = markOf(node);
	marks.set(node, mark);
	return mark;
}

function markOf(node: AgentNode): Mark {
	const family = familyOf(node);
	if (family.some(({ needsYou }) => needsYou === "question" || needsYou === "approval")) return "needsYou";
	if (family.some(({ needsYou }) => needsYou === "failure")) return "failed";
	const running = family.filter(({ status }) => status === "running");
	if (running.length > 0) return running.some(({ retry }) => retry !== undefined) ? "retrying" : "working";
	if (family.some(({ unread }) => unread === true)) return "unread";
	if (isAwaiting(node)) return "waiting";
	const wakes = family.some(({ watches = [], schedules = [] }) => watches.length + schedules.length > 0);
	return !wakes && landedOf(landingsOf(family))?.over === true ? "done" : "none";
}

/** Whether something a family waits for will make it go on by itself. */
export function isAwaiting(node: AgentNode): boolean {
	return familyOf(node).some((agent) => {
		const { watches, schedules } = awaitedBy(agent);
		return watches.length + schedules.length > 0;
	});
}

const searched = new WeakMap<AgentRow, string>();

export function searchText(agent: AgentRow): string {
	const known = searched.get(agent);
	if (known !== undefined) return known;
	const text =
		`${agent.name} ${agent.task} ${agent.activity ?? ""} ${agent.project?.name ?? ""} ${agent.repo ?? ""}`.toLowerCase();
	searched.set(agent, text);
	return text;
}

/** The agents whose name, task, status line, project or repository holds every word of `search`. */
export function matching(agents: readonly AgentRow[], search: string): AgentRow[] {
	const words = search.toLowerCase().split(/\s+/);
	return agents
		.filter((agent) => {
			const text = searchText(agent);
			return words.every((word) => text.includes(word));
		})
		.toSorted((a, b) => b.updatedAt - a.updatedAt);
}
