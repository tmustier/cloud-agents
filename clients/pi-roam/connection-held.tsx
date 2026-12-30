import { idOf, PI_WORKSPACE, type SessionId, type WorkspaceId } from "@earendil-works/pi-roam/v1";
import { useThing, useThings, useWorkspace } from "@earendil-works/pi-roam/v1/web";
import type { ReactNode } from "react";
import { type AgentRow, type ConnectionId, ConnectionKind } from "./contract.ts";

const READ = ["agents", "approvals", "refreshedAt", "sessions", "url"] as const;

function useLists(pi: WorkspaceId, thing: ConnectionId) {
	const hold = useThing(ConnectionKind, pi, thing, READ);
	return hold.kind === "ready" ? hold.held : undefined;
}
export type Lists = NonNullable<ReturnType<typeof useLists>>;

type Ask = {
	readonly children: (held: Lists, pi: WorkspaceId) => ReactNode;
	readonly otherwise?: () => ReactNode;
};

/** This Pi's cloud-agents connection, held with its lists; `otherwise` while there is none to hold. */
export function Connection(ask: Ask) {
	const global = useWorkspace(PI_WORKSPACE, ["info"]);
	const info = global.kind === "ready" ? global.held.data.info : undefined;
	return info?.present === true ? <OnPi {...ask} pi={info.workspace} /> : (ask.otherwise?.() ?? null);
}

function OnPi({ pi, ...ask }: Ask & { readonly pi: WorkspaceId }) {
	const connections = useThings(pi, { kind: ConnectionKind });
	const row = connections.kind === "ready" ? connections.rows[0] : undefined;
	const thing = row && idOf(ConnectionKind, row);
	return thing === undefined ? (ask.otherwise?.() ?? null) : <Holding {...ask} pi={pi} thing={thing} />;
}

function Holding({ children, otherwise, pi, thing }: Ask & { readonly pi: WorkspaceId; readonly thing: ConnectionId }) {
	const held = useLists(pi, thing);
	return held === undefined ? (otherwise?.() ?? null) : children(held, pi);
}

/** The agent a session shows, as the connection last listed it. */
export type SessionAgent = {
	readonly agent: string;
	/** The workspace the connection lives in, which its addresses name. */
	readonly pi: WorkspaceId;
	/** Missing until the Worker's list has it. */
	readonly row: AgentRow | undefined;
	readonly lists: Lists["data"];
	/** What the reader may do with the connection; missing for one who may only look. */
	readonly use: Lists["can"]["use"];
	readonly read: Lists["can"]["read"];
};

/** The cloud agent that `session` shows; `otherwise` for a session that runs elsewhere, and until that is known. */
export function OfSession({
	session,
	children,
	otherwise,
}: {
	readonly session: SessionId;
	readonly children: (of: SessionAgent) => ReactNode;
	readonly otherwise?: () => ReactNode;
}) {
	return (
		<Connection otherwise={otherwise}>
			{(held, pi) => {
				const agent = (held.data.sessions ?? []).find((one) => one.session === session)?.agent;
				if (agent === undefined) return otherwise?.() ?? null;
				const row = held.data.agents.find((one) => one.id === agent);
				return children({ agent, pi, row, lists: held.data, use: held.can.use, read: held.can.read });
			}}
		</Connection>
	);
}
