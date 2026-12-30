import {
	type Context,
	type JsonValue,
	Request,
	type RequestId,
	RequestInbox,
	type WorkspaceId,
} from "@earendil-works/pi-roam/v1";
import { useAction, useHeld } from "@earendil-works/pi-roam/v1/web";
import { useEffect, useRef, useState } from "react";
import { Connection, type Lists } from "./connection-held.tsx";
import { ApprovalRequest, QuestionRequest, SETTLED_ELSEWHERE } from "./requests.ts";

/** A request of a cloud agent's that the reader can answer now. */
export type Waiting = {
	readonly request: RequestId;
	readonly kind: "question" | "approval";
	/** The session that asked. */
	readonly session: WorkspaceId;
	readonly agent: string;
	/** The question's id, or the call's task and key, at the Worker. */
	readonly id: string;
	readonly raisedAt: number;
};

const NONE: readonly Waiting[] = [];
const PAGE = 100;

const text = (value: JsonValue | undefined): string => (typeof value === "string" ? value : "");
const record = (value: JsonValue): Record<string, JsonValue> =>
	typeof value === "object" && value !== null && !Array.isArray(value) ? value : {};

function waitingOf(row: {
	readonly request: RequestId;
	readonly type: string;
	readonly workspace: WorkspaceId;
	readonly input: JsonValue;
	readonly raisedAt: number;
}): Waiting[] {
	const input = record(row.input);
	const from = { request: row.request, session: row.workspace, agent: text(input.agent), raisedAt: row.raisedAt };
	if (row.type === QuestionRequest.name) return [{ ...from, kind: "question", id: text(input.id) }];
	if (row.type === ApprovalRequest.name) {
		return [{ ...from, kind: "approval", id: `${text(input.task)}/${text(input.key)}` }];
	}
	return [];
}

/** The cloud agents' requests in the reader's Inbox, read again whenever the Inbox changes. */
export function useWaiting(wanted = true): readonly Waiting[] {
	const hold = useHeld(RequestInbox, wanted ? {} : undefined, ["revision"]);
	const held = hold.kind === "ready" ? hold.held : undefined;
	const revision = held?.data.revision;
	const { overlap } = useAction(held);
	const [waiting, setWaiting] = useState(NONE);
	// biome-ignore lint/correctness/useExhaustiveDependencies: a new revision is what asks for a new read.
	useEffect(() => {
		if (held === undefined) return;
		let current = true;
		void overlap(async (ctx) => {
			const found: Waiting[] = [];
			let after: RequestId | undefined;
			do {
				const page = await held.plain.actionablePage(
					{ limit: PAGE, ...(after === undefined ? {} : { after }) },
					ctx,
				);
				found.push(...page.rows.flatMap(waitingOf));
				after = page.next;
			} while (after !== undefined && current);
			return found;
		}).then((read) => {
			if (current && read.kind === "done") setWaiting(read.value);
		});
		return () => {
			current = false;
		};
	}, [held, revision, overlap]);
	return wanted ? waiting : NONE;
}

/** Whether the Worker, as last read, still has what `waiting` is about. */
function stillWaits(waiting: Waiting, { agents, approvals }: Lists["data"]): boolean {
	if (waiting.kind === "approval") {
		return approvals.some(
			(one) => one.agentId === waiting.agent && `${one.taskId}/${one.key}` === waiting.id && one.until > Date.now(),
		);
	}
	const agent = agents.find((one) => one.id === waiting.agent);
	return agent?.archivedAt === undefined && (agent?.asks ?? []).some((ask) => ask.id === waiting.id);
}

/**
 * Closes the reader's requests whose question or call was settled at the Worker meanwhile, as from the web page.
 * Pi lets only a person close a request, so their own page does it, wherever in Pi they are.
 */
export function TidyRequests() {
	return <Connection>{(held) => <Tidy lists={held.data} refresh={held.can.read?.refresh} />}</Connection>;
}

function Tidy({
	lists,
	refresh,
}: {
	readonly lists: Lists["data"];
	readonly refresh: ((ctx: Context) => Promise<unknown>) | undefined;
}) {
	const waiting = useWaiting();
	useToldAtOnce(refresh);
	return waiting
		.filter((one) => lists.refreshedAt > one.raisedAt && !stillWaits(one, lists))
		.map((one) => <Close key={one.request} request={one.request} />);
}

/**
 * Has the server read the Worker's lists whenever the reader's Inbox changes: that read tells the Worker what was
 * answered in Pi, which otherwise waits for the server's own look, a minute at most.
 */
function useToldAtOnce(refresh: ((ctx: Context) => Promise<unknown>) | undefined) {
	const hold = useHeld(RequestInbox, {}, ["revision"]);
	const revision = hold.kind === "ready" ? hold.held.data.revision : undefined;
	const { overlap } = useAction();
	const last = useRef(revision);
	useEffect(() => {
		if (revision === undefined || refresh === undefined) return;
		const first = last.current === undefined;
		const changed = last.current !== revision;
		last.current = revision;
		if (changed && !first) void overlap((ctx) => refresh(ctx));
	}, [revision, refresh, overlap]);
}

function Close({ request }: { readonly request: RequestId }) {
	const hold = useHeld(Request, { request }, []);
	const decline = hold.kind === "ready" ? hold.held.can.respond?.decline : undefined;
	const { overlap } = useAction();
	const asked = useRef(false);
	useEffect(() => {
		if (decline === undefined || asked.current) return;
		asked.current = true;
		void overlap((ctx) => decline({ why: SETTLED_ELSEWHERE }, ctx));
	}, [decline, overlap]);
	return null;
}
