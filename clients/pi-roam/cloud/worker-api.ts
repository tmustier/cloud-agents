import { updateRows } from "../shared/list-update.ts";
import type { ScheduleRow } from "../shared/schedule-label.ts";
import type { AgentRow, ApprovalRow, AskRow, Outcome, PlanRow, TopicRow } from "./contract.ts";

export type WorkerList = { cursor: string | undefined; agents: AgentRow[]; approvals: ApprovalRow[] };

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

const TIMEOUT_MS = 20_000; // agent-default (not a user rule): 2026-12-21
/** A sandbox may have to wake first. */
const DESKTOP_TIMEOUT_MS = 90_000; // agent-default (not a user rule): 2026-12-23
/** How long the Worker holds one `wait` open, within `TIMEOUT_MS`. */
const WAIT_MS = 15_000; // agent-default (not a user rule): 2026-12-26

export function normalUrl(url: string): string {
	const parsed = new URL(url.trim());
	if (parsed.protocol !== "https:" && parsed.protocol !== "http:") throw new Error("The address must be http(s)");
	return parsed.origin + parsed.pathname.replace(/\/+$/, "");
}

/** The Worker's answer that it won't do what was asked. */
export class WorkerRefusal extends Error {
	readonly status: number;
	constructor(status: number, message: string) {
		super(message);
		this.status = status;
	}
}

async function refusal(response: Response): Promise<WorkerRefusal> {
	let why = "";
	try {
		const answer = (await response.json()) as { error?: unknown };
		if (typeof answer.error === "string") why = `: ${answer.error}`;
	} catch {}
	return new WorkerRefusal(
		response.status,
		`The Worker answered ${response.status} ${response.statusText}${why}`.trim(),
	);
}

const TOO_LARGE = "This file is too large to show in Pi.";

export function workerApi(fetchImpl: FetchLike, base: string, token: string) {
	const call = async (
		method: "GET" | "POST",
		path: string,
		body?: unknown,
		timeout = TIMEOUT_MS,
	): Promise<unknown> => {
		const response = await fetchImpl(`${base}${path}`, {
			method,
			headers: {
				authorization: `Bearer ${token}`,
				...(body === undefined ? {} : { "content-type": "application/json" }),
			},
			...(body === undefined ? {} : { body: JSON.stringify(body) }),
			signal: AbortSignal.timeout(timeout),
		});
		if (!response.ok) throw await refusal(response);
		return response.json();
	};
	const id = (agent: string) => encodeURIComponent(agent);
	return {
		readList: async (before?: WorkerList): Promise<WorkerList> => {
			const since = before?.cursor === undefined ? "" : `&since=${encodeURIComponent(before.cursor)}`;
			const answer = await call("GET", `/agents?all=1&changes=1${since}`);
			const update = record(answer);
			const legacy = Array.isArray(answer);
			const rows = list(legacy ? answer : update?.agents)
				.map(toAgent)
				.filter((row): row is AgentRow => row !== undefined);
			const delta = update?.delta === true;
			if (!delta) rows.sort((a, b) => b.createdAt - a.createdAt);
			const agents = updateRows(before?.agents, { agents: rows, delta });
			const waiting = legacy ? await call("GET", "/approvals") : update?.approvals;
			const approvals =
				delta && waiting === undefined && before !== undefined
					? before.approvals
					: list(waiting)
							.map(toApproval)
							.filter((row): row is ApprovalRow => row !== undefined)
							.sort((a, b) => a.createdAt - b.createdAt);
			return { cursor: typeof update?.cursor === "string" ? update.cursor : undefined, agents, approvals };
		},
		repositories: async (): Promise<string[]> =>
			list(await call("GET", "/repositories")).flatMap((row) => text(record(row)?.repo) || []),
		startIn: async (repo: string): Promise<string> => {
			const made = text(record(await call("POST", "/agents", { repo }))?.id);
			if (made === "") throw new Error("The Worker started no agent");
			return made;
		},
		start: async (of: Start): Promise<Started> => {
			const made = record(await call("POST", "/agents", of));
			const agent = text(made?.id);
			if (agent === "") throw new Error("The Worker started no agent");
			return { agent, name: text(made?.name), model: text(made?.model), operation: text(made?.operationId) };
		},
		send: async (agent: string, of: { readonly text: string; readonly steer: boolean }): Promise<string> =>
			text(record(await call("POST", `/agents/${id(agent)}/messages`, of))?.operationId),
		answer: async (
			agent: string,
			answers: readonly { readonly id: string; readonly text: string }[],
		): Promise<string> => text(record(await call("POST", `/agents/${id(agent)}/messages`, { answers }))?.operationId),
		skip: (agent: string, ids: readonly string[]) => call("POST", `/agents/${id(agent)}/skip`, { ids }),
		/** A file the agent sent or was sent, whole, unless it is larger than `most` bytes; `page`: as the Worker frames a web page. */
		file: async (
			agent: string,
			file: string,
			of: { readonly most: number; readonly page: boolean },
		): Promise<{ readonly bytes: Uint8Array; readonly type: string }> => {
			const path = `/files/${encodeURIComponent(file)}?agent=${id(agent)}${of.page ? "&as=page" : ""}`;
			const response = await fetchImpl(`${base}${path}`, {
				method: "GET",
				headers: { authorization: `Bearer ${token}` },
				signal: AbortSignal.timeout(TIMEOUT_MS),
			});
			if (!response.ok) throw await refusal(response);
			if (Number(response.headers.get("content-length") ?? 0) > of.most) throw new WorkerRefusal(413, TOO_LARGE);
			const bytes = new Uint8Array(await response.arrayBuffer());
			if (bytes.byteLength > of.most) throw new WorkerRefusal(413, TOO_LARGE);
			return { bytes, type: response.headers.get("content-type") ?? "application/octet-stream" };
		},
		wait: async (agent: string, operation: string): Promise<Outcome> =>
			toOutcome(await call("GET", `/agents/${id(agent)}/wait/${encodeURIComponent(operation)}?timeout=${WAIT_MS}`)),
		abort: (agent: string) => call("POST", `/agents/${id(agent)}/abort`),
		seen: (agent: string, through: number) => call("POST", `/agents/${id(agent)}/seen`, { through }),
		stop: (agent: string, tree: boolean) => call("POST", `/agents/${id(agent)}/stop`, { tree }),
		unwatch: (agent: string, url: string) => call("POST", `/agents/${id(agent)}/watches`, { stop: url }),
		unschedule: (agent: string, schedule: string) =>
			call("POST", `/agents/${id(agent)}/schedules`, { stop: schedule }),
		archive: (agent: string) => call("POST", `/agents/${id(agent)}/archive`),
		startDesktop: (agent: string) => call("POST", `/agents/${id(agent)}/desktop`, {}, DESKTOP_TIMEOUT_MS),
		restore: (agent: string) => call("POST", `/agents/${id(agent)}/restore`),
		decide: ({ key, ...decision }: Decision) => call("POST", `/approvals/${encodeURIComponent(key)}`, decision),
	};
}

type Decision = Pick<ApprovalRow, "key" | "agentId" | "taskId"> & {
	readonly allow: boolean;
	readonly reason?: string | undefined;
};

type Start = {
	readonly task: string;
	readonly repo?: string | undefined;
	readonly model?: string | undefined;
	readonly name?: string | undefined;
};
type Started = { readonly agent: string; readonly name: string; readonly model: string; readonly operation: string };

export type WorkerApi = ReturnType<typeof workerApi>;

const list = (value: unknown): unknown[] => {
	if (!Array.isArray(value)) throw new Error("The Worker's answer is not a list");
	return value;
};
const text = (v: unknown) => (typeof v === "string" ? v : "");
const number = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : 0);
const record = (v: unknown): Record<string, unknown> | undefined =>
	typeof v === "object" && v !== null ? (v as Record<string, unknown>) : undefined;

function toAgent(value: unknown): AgentRow | undefined {
	const r = record(value);
	if (r === undefined || typeof r.id !== "string") return undefined;
	return {
		id: r.id,
		name: text(r.name) || r.id.slice(0, 8),
		task: text(r.task),
		model: text(r.model),
		status: text(r.status),
		...(typeof r.activity === "string" ? { activity: r.activity } : {}),
		...(typeof r.parentId === "string" ? { parentId: r.parentId } : {}),
		...(typeof r.requestId === "string" ? { requestId: r.requestId } : {}),
		...(typeof r.target === "string" ? { target: r.target } : {}),
		...(Array.isArray(r.watches) ? { watches: r.watches.filter((url) => typeof url === "string") } : {}),
		...(Array.isArray(r.schedules) ? { schedules: r.schedules.flatMap(toSchedule) } : {}),
		pendingApprovals: number(r.pendingApprovals),
		usageCost: number(r.usageCost),
		createdAt: number(r.createdAt),
		updatedAt: number(r.updatedAt),
		...(typeof r.archivedAt === "number" ? { archivedAt: r.archivedAt } : {}),
		...(typeof r.repo === "string" ? { repo: r.repo } : {}),
		...(typeof r.unread === "boolean" ? { unread: r.unread } : {}),
		...(typeof r.saidThrough === "number" ? { saidThrough: r.saidThrough } : {}),
		...(isNeed(r.needsYou) ? { needsYou: r.needsYou } : {}),
		...(Array.isArray(r.replies) ? { replies: r.replies.filter((reply) => typeof reply === "string") } : {}),
		...(Array.isArray(r.asks) && r.asks.length > 0 ? { asks: r.asks.flatMap(toAsk) } : {}),
		...toPlan(record(r.plan)),
		...toTopics(record(r.topics)),
		...(typeof r.pinned === "boolean" ? { pinned: r.pinned } : {}),
		...(typeof r.pinOrder === "number" ? { pinOrder: r.pinOrder } : {}),
		...toLater(record(r.later)),
		...(typeof r.needsAt === "number" ? { needsAt: r.needsAt } : {}),
		...(typeof r.saidAt === "number" ? { saidAt: r.saidAt } : {}),
		...(typeof r.askedAt === "number" ? { askedAt: r.askedAt } : {}),
		...(typeof r.owner === "string" ? { owner: r.owner } : {}),
		...(r.sharing === "private" || r.sharing === "view" || r.sharing === "prompt" ? { sharing: r.sharing } : {}),
		...(r.access === "view" || r.access === "prompt" ? { access: r.access } : {}),
	};
}

function toAsk(value: unknown): AskRow[] {
	const r = record(value);
	if (r === undefined || typeof r.id !== "string" || typeof r.question !== "string") return [];
	const form =
		r.secret !== undefined ? "secret" : r.connect !== undefined ? "connect" : r.fill !== undefined ? "fill" : "";
	return [
		{
			id: r.id,
			question: r.question,
			...(typeof r.why === "string" ? { why: r.why } : {}),
			options: (Array.isArray(r.options) ? r.options : []).flatMap((one) => {
				const option = record(one);
				return typeof option?.label !== "string"
					? []
					: [
							{
								label: option.label,
								...(typeof option.about === "string" ? { about: option.about } : {}),
								...(typeof option.against === "string" ? { against: option.against } : {}),
								...(typeof option.effect === "string" ? { effect: option.effect } : {}),
							},
						];
			}),
			...(typeof r.pick === "string" ? { pick: r.pick } : {}),
			...(r.multiple === true ? { multiple: true } : {}),
			...(Array.isArray(r.picks) ? { picks: r.picks.filter((one) => typeof one === "string") } : {}),
			...(form === "" ? {} : { form }),
			at: number(r.at),
		},
	];
}

function toPlan(r: Record<string, unknown> | undefined): { plan?: PlanRow } {
	if (!Array.isArray(r?.steps) || r.steps.length === 0) return {};
	return { plan: { steps: r.steps.filter((step) => typeof step === "string"), done: number(r.done) } };
}

const TOPIC_STATES = ["yours", "open", "later", "done"] as const;

function toTopics(r: Record<string, unknown> | undefined): Pick<AgentRow, "topics"> {
	if (!Array.isArray(r?.list) || r.list.length === 0) return {};
	const list = r.list.flatMap((one): TopicRow[] => {
		const topic = record(one);
		const state = TOPIC_STATES.find((known) => known === topic?.state);
		return typeof topic?.title !== "string" || state === undefined
			? []
			: [{ title: topic.title, state, ...(typeof topic.note === "string" ? { note: topic.note } : {}) }];
	});
	return { topics: { list, at: number(r.at) } };
}

function toLater(r: Record<string, unknown> | undefined): Pick<AgentRow, "later"> {
	if (typeof r?.at !== "number") return {};
	return {
		later: {
			at: r.at,
			...(typeof r.until === "number" ? { until: r.until } : {}),
			...(r.pin === true ? { pin: true } : {}),
		},
	};
}

const isNeed = (v: unknown): v is NonNullable<AgentRow["needsYou"]> =>
	v === "approval" || v === "question" || v === "failure";

function toOutcome(value: unknown): Outcome {
	const r = record(value);
	if (r?.status === "done") return { status: "done", text: text(r.text) };
	if (r?.status === "unanswered") return { status: "unanswered", reason: text(r.reason) || "unknown" };
	return { status: "running" };
}

function toSchedule(value: unknown): ScheduleRow[] {
	const r = record(value);
	const time = toTime(record(r?.time));
	if (r === undefined || time === undefined || typeof r.id !== "string") return [];
	const last = record(r.last);
	return [
		{
			id: r.id,
			time,
			message: text(r.message),
			...(typeof r.script === "string" ? { script: r.script } : {}),
			nextAt: number(r.nextAt),
			...(last === undefined ? {} : { last: { at: number(last.at), result: text(last.result) } }),
		},
	];
}

function toTime(r: Record<string, unknown> | undefined): ScheduleRow["time"] | undefined {
	if (typeof r?.once === "number") return { once: r.once };
	if (typeof r?.everyMinutes === "number") return { everyMinutes: r.everyMinutes };
	if (typeof r?.at !== "string" || typeof r.timeZone !== "string") return undefined;
	const days = Array.isArray(r.days) ? { days: r.days.filter((day) => typeof day === "number") } : {};
	return { at: r.at, timeZone: r.timeZone, ...days };
}

function toApproval(value: unknown): ApprovalRow | undefined {
	const r = record(value);
	if (r === undefined || r.decision !== undefined) return undefined;
	const key = text(r.key);
	const agentId = text(r.agentId);
	const taskId = text(r.taskId);
	if (!key || !agentId || !taskId) return undefined;
	return {
		key,
		agentId,
		taskId,
		tool: text(r.tool),
		arguments: JSON.stringify({ ...record(r.draft), ...record(r.arguments) }, null, 2),
		createdAt: number(r.createdAt),
		until: number(r.until),
	};
}
