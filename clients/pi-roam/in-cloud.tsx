import { idOf, PI_WORKSPACE, type SessionId, type WorkspaceId } from "@earendil-works/pi-roam/v1";
import { useAction, useThing, useThings, useWorkspace } from "@earendil-works/pi-roam/v1/web";
import { type ReactNode, useEffect, useState } from "react";
import { type ConnectionId, ConnectionKind } from "./contract.ts";

const NO_READ = [] as const;

type Use = NonNullable<ReturnType<typeof useConnection>>;
export type Cloud = {
	readonly agent: string;
	readonly pi: WorkspaceId;
	readonly thing: ConnectionId;
	readonly use: Use;
};
type Ask = {
	readonly session: SessionId;
	readonly children: (cloud: Cloud) => ReactNode;
	/** Shows while the agent isn't known yet, and for a session that runs elsewhere. */
	readonly otherwise: (why: "loading" | "local") => ReactNode;
};

/** Finds the agent `session` runs in, through this Pi's cloud-agents connection. */
export function InCloud(ask: Ask) {
	const global = useWorkspace(PI_WORKSPACE, ["info"]);
	const info = global.kind === "ready" ? global.held.data.info : undefined;
	return info?.present === true ? <OnPi {...ask} pi={info.workspace} /> : ask.otherwise("loading");
}

function OnPi({ pi, ...ask }: Ask & { readonly pi: WorkspaceId }) {
	const connections = useThings(pi, { kind: ConnectionKind });
	if (connections.kind !== "ready") return ask.otherwise("loading");
	const row = connections.rows[0];
	const thing = row && idOf(ConnectionKind, row);
	return thing === undefined ? ask.otherwise("local") : <OnConnection {...ask} pi={pi} thing={thing} />;
}

function useConnection(pi: WorkspaceId, thing: ConnectionId) {
	const hold = useThing(ConnectionKind, pi, thing, NO_READ);
	return hold.kind === "ready" ? hold.held.can.use : undefined;
}

function OnConnection({
	session,
	children,
	otherwise,
	pi,
	thing,
}: Ask & { readonly pi: WorkspaceId; readonly thing: ConnectionId }) {
	const use = useConnection(pi, thing);
	const [agent, setAgent] = useState<string | null>();
	const { overlap } = useAction();
	useEffect(() => {
		if (use === undefined) return;
		let left = false;
		void overlap((ctx) => use.agentOf({ session }, ctx)).then((result) => {
			if (!left && result.kind === "done") setAgent(result.value.agent);
		});
		return () => {
			left = true;
		};
	}, [use, session, overlap]);
	if (agent === null) return otherwise("local");
	return agent === undefined || use === undefined ? otherwise("loading") : children({ agent, pi, thing, use });
}
