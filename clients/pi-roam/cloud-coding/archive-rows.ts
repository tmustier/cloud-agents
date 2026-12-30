import type { ArchivedRow, EpochMs } from "@earendil-works/pi-roam/v1";
import type { AgentRow } from "../shared/agent-row.ts";

export type CloudArchived = {
	readonly kind: "cloud";
	readonly id: string;
	readonly name: string;
	readonly at: EpochMs;
};
export type LocalArchived = {
	readonly kind: "local";
	readonly id: string;
	readonly at: EpochMs;
	readonly row: ArchivedRow;
};

/**
 * One archive, newest first: Pi's own rows, and the Worker's archived agents. An agent the Worker says is archived shows
 * once, as the Worker's, also where Pi has a session for it.
 */
export function archiveOf(
	local: readonly ArchivedRow[],
	agents: readonly AgentRow[],
	sessions: readonly { readonly session: string; readonly agent: string }[],
): readonly (LocalArchived | CloudArchived)[] {
	const archived = new Set(agents.flatMap(({ id, archivedAt }) => (archivedAt === undefined ? [] : [id])));
	const cloud = agents.flatMap(({ id, name, target, parentId, archivedAt }): CloudArchived[] =>
		// Pi can't open an agent that runs on a runner; one archived with its parent comes back with it.
		archivedAt === undefined ||
		target?.startsWith("runner:") === true ||
		(parentId !== undefined && parentId !== id && archived.has(parentId))
			? []
			: [{ kind: "cloud", id, name, at: archivedAt as EpochMs }],
	);
	const shown = new Set(sessions.flatMap(({ session, agent }) => (archived.has(agent) ? [session] : [])));
	const own = local.flatMap((row): LocalArchived[] =>
		shown.has(row.workspace) ? [] : [{ kind: "local", id: row.workspace, at: row.archivedAt, row }],
	);
	return [...own, ...cloud].toSorted((a, b) => b.at - a.at);
}
