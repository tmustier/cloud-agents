import { useAction } from "@earendil-works/pi-roam/v1/web";
import type { ComposerButtonProps } from "@earendil-works/pi-roam/v1/web/transcript";
import { useEffect } from "react";
import { OfSession, type SessionAgent } from "./connection-held.tsx";
import type { AgentRow } from "./contract.ts";
import { useFreshList } from "./fresh-list.ts";

/**
 * Tells the Worker that its owner has read what the agent said last, once a page they look at shows the session: the
 * Worker then stops calling them to it elsewhere.
 */
export function useSeen(
	use: Pick<NonNullable<SessionAgent["use"]>, "seen"> | undefined,
	agent: string,
	row: Pick<AgentRow, "unread" | "saidThrough"> | undefined,
) {
	const { overlap } = useAction();
	const through = row?.unread === true ? row.saidThrough : undefined;
	useEffect(() => {
		if (through === undefined || use === undefined) return;
		const tell = () => {
			if (document.visibilityState === "visible") void overlap((ctx) => use.seen({ agent, through }, ctx));
		};
		tell();
		document.addEventListener("visibilitychange", tell);
		return () => document.removeEventListener("visibilitychange", tell);
	}, [use, agent, through, overlap]);
}

/**
 * What showing a cloud session does, in whichever screen draws Pi's message box under it: the lists stay fresh, and
 * the Worker learns that its owner has read the agent. It draws nothing.
 */
export function ShownBelow({ where }: ComposerButtonProps) {
	if (where.session === undefined) return null;
	return (
		<OfSession key={where.session} session={where.session}>
			{(of) => <Shown of={of} />}
		</OfSession>
	);
}

function Shown({ of }: { readonly of: SessionAgent }) {
	useFreshList(of.read, true);
	useSeen(of.use, of.agent, of.row);
	return null;
}
