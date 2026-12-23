import {
	admin,
	arr,
	bool,
	type IdOf,
	int,
	lit,
	map,
	method,
	nul,
	num,
	obj,
	oneOf,
	opt,
	participant,
	Server,
	SessionId,
	type Static,
	str,
	union,
	viewer,
	WorkspaceId,
} from "@earendil-works/pi-roam/v1";
import { Machine } from "@earendil-works/pi-roam/v1/environments";
import type { RouteShape } from "@earendil-works/pi-roam/v1/web";
import { messages } from "./messages.ts";
import { cloudPlugin } from "./plugin.ts";

const ScheduleRow = obj({
	id: str(),
	time: union([
		obj({ everyMinutes: num() }),
		obj({ at: str(), timeZone: str(), days: opt(arr(num())) }),
		obj({ once: num() }),
	]),
	message: str(),
	script: opt(str()),
	nextAt: num(),
	last: opt(obj({ at: num(), result: str() })),
});

export const AgentRow = obj({
	id: str(),
	name: str(),
	task: str(),
	model: str(),
	status: str(),
	activity: opt(str()),
	parentId: opt(str()),
	target: opt(str()),
	watches: opt(arr(str())),
	schedules: opt(arr(ScheduleRow)),
	pendingApprovals: num(),
	usageCost: num(),
	createdAt: num(),
	updatedAt: num(),
	archivedAt: opt(num()),
});
export type AgentRow = Static<typeof AgentRow>;

export const ApprovalRow = obj({
	key: str(),
	agentId: str(),
	tool: str(),
	arguments: str(),
	createdAt: num(),
	until: num(),
});
export type ApprovalRow = Static<typeof ApprovalRow>;

const AgentArg = obj({ agent: str({ max: 100 }) });

export const ConnectionView = cloudPlugin.view("connection");

export const CloudApp = cloudPlugin.app("agents");

export type Screen =
	| { readonly kind: "list" }
	| { readonly kind: "new" }
	| { readonly kind: "connection" }
	| { readonly kind: "agent"; readonly id: string; readonly panel?: Panel };

/** What shows beside an agent's chat. */
export type Panel = "changes" | "terminal";

export const screenRoute: RouteShape<Screen> = {
	parse: (segments) => {
		const [first, second, ...rest] = segments;
		if (first === undefined) return { value: { kind: "list" }, inner: [] };
		if (first === "connection") return { value: { kind: "connection" }, inner: segments.slice(1) };
		if (first === "new") return { value: { kind: "new" }, inner: segments.slice(1) };
		if (first === "a" && second !== undefined && /^[\w-]{1,100}$/.test(second)) {
			return rest[0] === "changes" || rest[0] === "terminal"
				? { value: { kind: "agent", id: second, panel: rest[0] }, inner: rest.slice(1) }
				: { value: { kind: "agent", id: second }, inner: rest };
		}
		return undefined;
	},
	format: (screen) => {
		if (screen.kind === "list") return [];
		if (screen.kind !== "agent") return [screen.kind];
		return screen.panel === undefined ? ["a", screen.id] : ["a", screen.id, screen.panel];
	},
};

export const ConnectionKind = cloudPlugin.thing("connection", {
	version: 1,
	state: {
		url: str(),
		hasToken: bool(),
		error: str(),
		agents: arr(AgentRow),
		approvals: arr(ApprovalRow),
		refreshedAt: num(),
	},
	methods: {
		refresh: method(),
		/** The Pi session showing an agent, made if there is none. */
		session: method(
			obj({ agent: str({ max: 100 }), name: str({ max: 200 }), model: str({ max: 200 }) }),
			obj({ session: SessionId }),
		),
		start: method(
			obj({ task: str({ max: 20000 }), name: opt(str({ max: 200 })), model: opt(str({ max: 200 })) }),
			str(),
		),
		/** The GitHub repositories an agent can start in, last worked in first. */
		repositories: method(obj({}), arr(str())),
		/** Makes an agent in a repository, for a session to show and give its first message. */
		startIn: method(obj({ repo: str({ max: 300 }) }), str()),
		send: method(obj({ agent: str({ max: 100 }), text: str({ max: 20000 }), steer: bool() })),
		abort: method(AgentArg),
		/** Ends one of the agent's schedules. */
		unschedule: method(obj({ agent: str({ max: 100 }), id: str({ max: 100 }) })),
		archive: method(AgentArg),
		restore: method(AgentArg),
		stop: method(obj({ agent: str({ max: 100 }), tree: bool() })),
		/** Ends the agent's watch of an address on GitHub. */
		unwatch: method(obj({ agent: str({ max: 100 }), url: str({ max: 500 }) })),
		/** Where this person's page attaches to an agent's terminal, once within a minute. */
		terminal: method(obj({ workspace: WorkspaceId, agent: str({ max: 100 }) }), obj({ url: str() })),
		/** The agent a Pi session here runs in, if it runs in the cloud. */
		agentOf: method(obj({ session: SessionId }), obj({ agent: union([str(), nul()]) })),
		/** Starts an agent's desktop. Answers where this person's page opens one of its sockets, once within a minute. */
		desktop: method(
			obj({ workspace: WorkspaceId, agent: str({ max: 100 }), channel: oneOf("stream", "control") }),
			obj({ url: str() }),
		),
		decide: method(obj({ key: str({ max: 200 }), allow: bool(), reason: opt(str({ max: 2000 })) })),
		configure: method(obj({ url: str({ max: 500 }), token: str({ max: 4000 }) })),
		importFromCli: method(),
	},
	ticks: {
		read: {
			label: messages.message("tickRead"),
			gives: ["url", "hasToken", "error", "agents", "approvals", "refreshedAt", "refresh"],
			atLeast: viewer,
		},
		use: {
			label: messages.message("tickUse"),
			gives: [
				"read",
				"session",
				"start",
				"repositories",
				"startIn",
				"send",
				"abort",
				"stop",
				"unwatch",
				"unschedule",
				"archive",
				"restore",
				"decide",
				"terminal",
				"agentOf",
				"desktop",
			],
			atLeast: participant,
		},
		setup: {
			label: messages.message("tickConfigure"),
			for: "people",
			gives: ["use", "configure", "importFromCli"],
			atLeast: admin,
		},
	},
	seed: { name: "Cloud agents", input: {} },
});

export type ConnectionId = IdOf<typeof ConnectionKind>;
export const ConnectionId = str<ConnectionId>();

/** Where new sessions start to run in the cloud: each gets its own agent and sandbox on Cloudflare. */
export const CloudMachine = cloudPlugin.thing("machine", {
	implements: Machine,
	version: 1,
	input: obj({}),
	ticks: {},
	seed: { name: "Cloud", input: {} },
});

const Part = union([
	obj({ type: lit("text"), text: str() }),
	obj({ type: lit("thinking"), text: str() }),
	obj({ type: lit("image"), mimeType: str() }),
	obj({ type: lit("tool_call"), callId: str(), name: str(), arguments: map(str()) }),
	obj({
		type: lit("tool_result"),
		callId: str(),
		name: str(),
		text: str(),
		isError: bool(),
		patch: opt(str()),
		durationMs: opt(num()),
	}),
]);

export const Entry = obj({
	id: int(),
	role: oneOf("user", "assistant", "tool", "summary", "reset"),
	parts: arr(Part),
	source: opt(str()),
	author: opt(str()),
	at: opt(num()),
	model: opt(str()),
	error: opt(str()),
	clipped: opt(bool()),
});

const Live = obj({
	busy: bool(),
	partial: arr(Part),
	tools: arr(
		obj({ callId: str(), name: str(), status: oneOf("pending", "running", "parked", "done"), output: str() }),
	),
	queued: arr(obj({ id: int(), text: str(), steer: bool() })),
	compacting: bool(),
	retry: opt(obj({ at: num(), error: str() })),
	failure: opt(obj({ reason: str(), detail: opt(str()) })),
});

export const AgentTimeline = obj({ entries: arr(Entry), earlier: opt(int()), live: Live });

export const EntryPage = obj({ entries: arr(Entry), earlier: opt(int()) });

const ChangedFile = obj({
	path: str(),
	from: opt(str()),
	status: oneOf("added", "modified", "deleted", "renamed"),
	additions: num(),
	deletions: num(),
	patch: opt(str()),
	binary: opt(bool()),
	omitted: opt(bool()),
});
export type ChangedFile = Static<typeof ChangedFile>;

/** `live` was read from the running sandbox, `saved` after its last run. */
export const AgentChanges = obj({
	state: oneOf("live", "saved", "none", "runner"),
	repos: arr(obj({ path: str(), branch: opt(str()), files: arr(ChangedFile) })),
	more: num(),
	capturedAt: num(),
});
export type AgentChanges = Static<typeof AgentChanges>;

export const AgentFeed = cloudPlugin.remote("agent-feed", {
	version: 2,
	params: { workspace: WorkspaceId, connection: ConnectionId, agent: str({ max: 100 }) },
	hostAddress: () => Server(),
	admission: obj({}),
	state: {
		timeline: union([AgentTimeline, nul()]),
		problem: str(),
	},
	methods: {
		earlier: method(obj({ through: int() }), EntryPage),
		entry: method(obj({ id: int() }), Entry),
		changes: method(obj({}), AgentChanges),
	},
});
