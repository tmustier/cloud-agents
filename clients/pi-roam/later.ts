import type { AgentRow } from "./agent-row.ts";
import { currentHead, familyOf } from "./agent-tree.ts";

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
	if (agent.later === undefined) return false;
	const head = currentHead(agents, agent.id);
	return head !== undefined && isPutOff(agent, familyOf(head), now);
}

/** The time it comes back, absent if interrupted or waiting for news. */
export function returnAt(agent: Row, family: readonly Row[]): number | undefined {
	const until = agent.later?.until;
	return until !== undefined && !isCutShort(agent, family) ? until : undefined;
}

/** Whether the time it was put off to has come, and the person has not looked at it since. */
export function isBack(agent: Row, family: readonly Row[], now: number): boolean {
	const until = returnAt(agent, family);
	return until !== undefined && until <= now && (agent.seenAt ?? 0) < until;
}
