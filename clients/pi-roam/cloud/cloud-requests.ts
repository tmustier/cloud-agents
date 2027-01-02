import {
	type Ctx,
	type JsonValue,
	type PiRoamPrincipal,
	type RequestOutcome,
	type RequestType,
	reportError,
	type SessionId,
} from "@earendil-works/pi-roam/v1";
import { raiseAsServer } from "@earendil-works/pi-roam/v1/server";
import type { AgentRow, ApprovalRow } from "./contract.ts";
import type { CloudSession } from "./placements.ts";
import { ApprovalRequest, QuestionRequest, SETTLED_ELSEWHERE } from "./requests.ts";
import { type WorkerApi, WorkerRefusal } from "./worker-api.ts";

type Context = Ctx<PiRoamPrincipal>;
type Raise = Parameters<typeof raiseAsServer>[0];
type Settled = RequestOutcome;

/** A question or a call that waits at the Worker, as the request Pi gets for it. */
type Wait = {
	readonly session: SessionId;
	readonly type: RequestType<JsonValue, JsonValue>;
	readonly input: JsonValue;
	readonly why: string;
	readonly lasts?: number;
	/** Tells the Worker what the person decided in Pi. */
	readonly settle: (outcome: Settled, api: WorkerApi) => Promise<unknown>;
};

export type Waits = {
	/**
	 * Raises a request for each question and call that waits, and tells the Worker what people answered in Pi since the
	 * last time. `told`: the Worker was told something, so its lists are older than what it has now.
	 */
	sync(
		lists: { readonly agents: readonly AgentRow[]; readonly approvals: readonly ApprovalRow[] },
		ctx: Context,
	): Promise<{ readonly told: boolean }>;
};

// agent-default (not a user rule): 2026-12-30 — a request Pi closed by itself while its question still waits is asked anew at most this often in one read.
const RAISES = 3;

const record = (value: JsonValue | undefined): Record<string, JsonValue> =>
	typeof value === "object" && value !== null && !Array.isArray(value) ? value : {};

/** The first person's answer, or `undefined` for a request nobody answered. */
function answerOf(outcome: Settled): Record<string, JsonValue> | undefined {
	return outcome.kind === "resolved" ? record(outcome.answers[0]?.answer ?? record(outcome.result)) : undefined;
}

/** A person said no in Pi, as opposed to their page closing what was settled elsewhere. */
const isRefusal = (outcome: Settled): outcome is Extract<Settled, { kind: "declined" }> =>
	outcome.kind === "declined" && outcome.why !== SETTLED_ELSEWHERE;

/** The Worker has it no more: decided or answered there meanwhile, which is as good as told. */
const isGone = (error: unknown) => error instanceof WorkerRefusal && (error.status === 404 || error.status === 409);

function waiting(
	agents: readonly AgentRow[],
	approvals: readonly ApprovalRow[],
	sessions: readonly CloudSession[],
): Map<string, Wait> {
	const shown = new Map(sessions.map(({ agent, session }) => [agent, session]));
	const live = new Map(
		agents.flatMap((agent) => (agent.archivedAt === undefined ? [[agent.id, agent] as const] : [])),
	);
	const found = new Map<string, Wait>();
	for (const agent of live.values()) {
		const session = shown.get(agent.id);
		if (session === undefined) continue;
		for (const ask of agent.asks ?? []) {
			if (ask.form !== undefined) continue;
			found.set(`ask:${agent.id}:${ask.id}`, {
				session,
				type: QuestionRequest as RequestType<JsonValue, JsonValue>,
				input: {
					agent: agent.id,
					id: ask.id,
					question: ask.question,
					options: ask.options.map((option) => ({ ...option })),
					...(ask.pick === undefined ? {} : { pick: ask.pick }),
					...(ask.multiple === undefined ? {} : { multiple: ask.multiple }),
					...(ask.picks === undefined ? {} : { picks: [...ask.picks] }),
				},
				why: ask.why ?? "",
				settle: async (outcome, api) => {
					const said = answerOf(outcome)?.text;
					if (typeof said === "string") return api.answer(agent.id, [{ id: ask.id, text: said }]);
					if (isRefusal(outcome)) return api.skip(agent.id, [ask.id]);
				},
			});
		}
	}
	for (const approval of approvals) {
		const session = live.has(approval.agentId) ? shown.get(approval.agentId) : undefined;
		const left = approval.until - Date.now();
		if (session === undefined || left <= 0) continue;
		const call = { key: approval.key, agentId: approval.agentId, taskId: approval.taskId };
		found.set(`approval:${approval.agentId}:${approval.taskId}:${approval.key}`, {
			session,
			type: ApprovalRequest as RequestType<JsonValue, JsonValue>,
			input: {
				agent: approval.agentId,
				key: approval.key,
				task: approval.taskId,
				tool: approval.tool,
				arguments: approval.arguments,
				createdAt: approval.createdAt,
				until: approval.until,
			},
			why: "",
			lasts: left,
			settle: async (outcome, api) => {
				const answer = answerOf(outcome);
				if (answer !== undefined) {
					const reason =
						typeof answer.reason === "string" && answer.reason !== "" ? { reason: answer.reason } : {};
					return api.decide({ ...call, allow: answer.allow === true, ...(answer.allow === true ? {} : reason) });
				}
				if (isRefusal(outcome)) {
					return api.decide({
						...call,
						allow: false,
						...(outcome.why === undefined ? {} : { reason: outcome.why }),
					});
				}
			},
		});
	}
	return found;
}

/**
 * Keeps Pi's requests equal to what waits at the Worker, and tells the Worker what people answer in Pi. A request is
 * the session's own, so Pi's Inbox and every list of a session's requests have it, whichever plugin draws them.
 *
 * It keeps nothing between reads: a request has its wait's key, so raising it again finds the same one and how it
 * stands. An answer that could not be told (the Worker away, this server stopped) is told by the next read.
 */
export function followWaits(of: {
	readonly things: Raise;
	readonly sessions: () => readonly CloudSession[];
	readonly withApi: <T>(ctx: Context, fn: (api: WorkerApi) => Promise<T>) => Promise<T>;
}): Waits {
	const tell = async (wait: Wait, outcome: Settled, ctx: Context) => {
		try {
			await of.withApi(ctx, (api) => wait.settle(outcome, api));
		} catch (error) {
			if (!isGone(error)) throw error;
		}
	};

	/** Whether the Worker was told of an answer. */
	const raise = async (key: string, wait: Wait, ctx: Context): Promise<boolean> => {
		let raiseKey = key;
		for (let attempt = 0; attempt < RAISES; attempt++) {
			const { status } = await raiseAsServer(
				of.things,
				wait.type,
				{
					workspace: wait.session,
					input: wait.input,
					why: wait.why,
					by: { kind: "agent", session: wait.session },
					key: raiseKey,
					...(wait.lasts === undefined ? {} : { lasts: wait.lasts }),
				},
				ctx,
			);
			if (status === "open") return false;
			if (status.kind === "resolved" || isRefusal(status)) {
				await tell(wait, status, ctx);
				return true;
			}
			// Run out, or closed in Pi while the Worker still waits: asked anew, as another request.
			raiseKey = `${key}@${status.at}`;
		}
		return false;
	};

	let turn: Promise<unknown> = Promise.resolve();
	return {
		sync: ({ agents, approvals }, ctx) => {
			const run = turn.then(async () => {
				let told = false;
				for (const [key, wait] of waiting(agents, approvals, of.sessions())) {
					try {
						told = (await raise(key, wait, ctx)) || told;
					} catch (error) {
						reportError(`cloud-agents: ${key}: could not ask in Pi`, error, ctx);
					}
				}
				return { told };
			});
			turn = run.catch(() => {});
			return run;
		},
	};
}
