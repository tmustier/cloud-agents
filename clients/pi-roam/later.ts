import type { AgentRow } from "./agent-row.ts";
import { ancestorsOf } from "./agent-tree.ts";

type Row = Pick<AgentRow, "later" | "askedAt" | "needsAt" | "saidAt" | "seenAt">;

/** Whether something came between: the person wrote, an agent came to need them, or, with no time set, said something. */
function isCutShort({ later }: Row, family: readonly Row[]): boolean {
	return (
		later !== undefined &&
		family.some(({ askedAt = 0, needsAt = 0, saidAt = 0 }) => {
			const news = later.until === undefined ? saidAt : 0;
			return Math.max(askedAt, needsAt, news) > later.at;
		})
	);
}

/** Whether the person put `agent`, with all of its `family`, out of their sight and nothing has brought it back. */
export function isPutOff(agent: Row, family: readonly Row[], now: number): boolean {
	const { later } = agent;
	return later !== undefined && (later.until ?? Number.POSITIVE_INFINITY) > now && !isCutShort(agent, family);
}

/** `isPutOff` for an agent among all of them. */
export function isPutOffIn(agents: readonly AgentRow[], agent: AgentRow, now = Date.now()): boolean {
	return (
		agent.later !== undefined &&
		isPutOff(
			agent,
			agents.filter(({ id }) => id === agent.id || ancestorsOf(agents, id).includes(agent.id)),
			now,
		)
	);
}

/** Whether the time it was put off to has come, and the person has not looked at it since. */
export function isBack(agent: Row, family: readonly Row[], now: number): boolean {
	const until = agent.later?.until;
	return until !== undefined && until <= now && (agent.seenAt ?? 0) < until && !isCutShort(agent, family);
}
