import type { AgentChanges, AgentRow, ApprovalRow } from "./contract.ts";
import type { ScheduleRow } from "./schedule-label.ts";
import type { TimelineEntry, TimelinePage } from "./timeline.ts";

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

const TIMEOUT_MS = 20_000; // agent-default (not a user rule): 2026-12-21
/** A sandbox may have to wake first. */
const DESKTOP_TIMEOUT_MS = 90_000; // agent-default (not a user rule): 2026-12-23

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
		agents: async (): Promise<AgentRow[]> =>
			list(await call("GET", "/agents?all=1"))
				.map(toAgent)
				.filter((row): row is AgentRow => row !== undefined)
				.sort((a, b) => b.createdAt - a.createdAt),
		approvals: async (): Promise<ApprovalRow[]> =>
			list(await call("GET", "/approvals"))
				.map(toApproval)
				.filter((row): row is ApprovalRow => row !== undefined)
				.sort((a, b) => a.createdAt - b.createdAt),
		stream: async (agent: string, signal: AbortSignal): Promise<ReadableStream<Uint8Array>> => {
			const response = await fetchImpl(`${base}/agents/${id(agent)}/stream`, {
				headers: { authorization: `Bearer ${token}`, accept: "text/event-stream" },
				signal,
			});
			if (!response.ok) throw await refusal(response);
			if (response.body === null) throw new Error("The Worker answered an empty stream");
			return response.body;
		},
		entries: async (agent: string, through: number) =>
			(await call("GET", `/agents/${id(agent)}/entries?through=${through}`)) as TimelinePage,
		entry: async (agent: string, entry: number) =>
			(await call("GET", `/agents/${id(agent)}/entries/${entry}`)) as TimelineEntry,
		changes: async (agent: string): Promise<AgentChanges> => ({
			repos: [],
			more: 0,
			capturedAt: 0,
			...((await call("GET", `/agents/${id(agent)}/changes`)) as Pick<AgentChanges, "state"> &
				Partial<AgentChanges>),
		}),
		start: async (input: { task: string; name?: string | undefined; model?: string | undefined }) => {
			const body: Record<string, string> = { task: input.task };
			if (input.name) body.name = input.name;
			if (input.model) body.model = input.model;
			const record = (await call("POST", "/agents", body)) as { id?: unknown };
			if (typeof record.id !== "string") throw new Error("The Worker started no agent");
			return record.id;
		},
		repositories: async (): Promise<string[]> =>
			list(await call("GET", "/repositories")).flatMap((row) => text(record(row)?.repo) || []),
		startIn: async (repo: string): Promise<string> => {
			const made = text(record(await call("POST", "/agents", { repo }))?.id);
			if (made === "") throw new Error("The Worker started no agent");
			return made;
		},
		send: (agent: string, text: string, steer: boolean) =>
			call("POST", `/agents/${id(agent)}/messages`, { text, steer }),
		abort: (agent: string) => call("POST", `/agents/${id(agent)}/abort`, {}),
		stop: (agent: string, tree: boolean) => call("POST", `/agents/${id(agent)}/stop`, { tree }),
		unwatch: (agent: string, url: string) => call("POST", `/agents/${id(agent)}/watches`, { stop: url }),
		unschedule: (agent: string, schedule: string) =>
			call("POST", `/agents/${id(agent)}/schedules`, { stop: schedule }),
		archive: (agent: string) => call("POST", `/agents/${id(agent)}/archive`),
		startDesktop: (agent: string) => call("POST", `/agents/${id(agent)}/desktop`, {}, DESKTOP_TIMEOUT_MS),
		restore: (agent: string) => call("POST", `/agents/${id(agent)}/restore`),
		decide: (key: string, allow: boolean, reason?: string) =>
			call("POST", `/approvals/${encodeURIComponent(key)}`, reason ? { allow, reason } : { allow }),
	};
}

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
		...(typeof r.target === "string" ? { target: r.target } : {}),
		...(Array.isArray(r.watches) ? { watches: r.watches.filter((url) => typeof url === "string") } : {}),
		...(Array.isArray(r.schedules) ? { schedules: r.schedules.flatMap(toSchedule) } : {}),
		pendingApprovals: number(r.pendingApprovals),
		usageCost: number(r.usageCost),
		createdAt: number(r.createdAt),
		updatedAt: number(r.updatedAt),
		...(typeof r.archivedAt === "number" ? { archivedAt: r.archivedAt } : {}),
	};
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
	if (r === undefined || typeof r.key !== "string" || r.decision !== undefined) return undefined;
	return {
		key: r.key,
		agentId: text(r.agentId),
		tool: text(r.tool),
		arguments: JSON.stringify(r.arguments ?? {}, null, 2),
		createdAt: number(r.createdAt),
		until: number(r.until),
	};
}
