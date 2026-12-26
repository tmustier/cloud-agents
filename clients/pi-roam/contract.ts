import {
	admin,
	arr,
	bool,
	type IdOf,
	method,
	nul,
	num,
	obj,
	oneOf,
	opt,
	participant,
	SessionId,
	type Static,
	str,
	union,
	viewer,
	WorkspaceId,
} from "@earendil-works/pi-roam/v1";
import { Machine } from "@earendil-works/pi-roam/v1/environments";
import { messages } from "./messages.ts";
import { CloudSession } from "./placements.ts";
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
	/** With `agentId`, the call that asked: calls with the same arguments share a key. */
	taskId: str(),
	tool: str(),
	arguments: str(),
	createdAt: num(),
	until: num(),
});
export type ApprovalRow = Static<typeof ApprovalRow>;

export const ConnectionKind = cloudPlugin.thing("connection", {
	version: 1,
	state: {
		url: str(),
		hasToken: bool(),
		error: str(),
		agents: arr(AgentRow),
		approvals: arr(ApprovalRow),
		refreshedAt: num(),
		/** The Pi sessions that run in the cloud. */
		sessions: arr(CloudSession),
	},
	methods: {
		refresh: method(),
		/** Restores an archived agent. Answers the session that shows it. */
		restore: method(obj({ agent: str({ max: 100 }) }), obj({ session: SessionId })),
		/** Ends one of the agent's schedules. */
		unschedule: method(obj({ agent: str({ max: 100 }), id: str({ max: 100 }) })),
		/** Ends the agent's watch of an address on GitHub. */
		unwatch: method(obj({ agent: str({ max: 100 }), url: str({ max: 500 }) })),
		/** The agent a Pi session here runs in, if it runs in the cloud. */
		agentOf: method(obj({ session: SessionId }), obj({ agent: union([str(), nul()]) })),
		/** Starts an agent's desktop. Answers where this person's page opens one of its sockets, once within a minute. */
		desktop: method(
			obj({ workspace: WorkspaceId, agent: str({ max: 100 }), channel: oneOf("stream", "control") }),
			obj({ url: str() }),
		),
		decide: method(
			obj({
				key: str({ max: 200 }),
				agentId: str({ max: 100 }),
				taskId: str({ max: 100 }),
				allow: bool(),
				reason: opt(str({ max: 2000 })),
			}),
		),
		configure: method(obj({ url: str({ max: 500 }), token: str({ max: 4000 }) })),
		importFromCli: method(),
	},
	ticks: {
		read: {
			label: messages.message("tickRead"),
			gives: ["url", "hasToken", "error", "agents", "approvals", "refreshedAt", "sessions", "refresh"],
			atLeast: viewer,
		},
		use: {
			label: messages.message("tickUse"),
			gives: ["read", "restore", "unwatch", "unschedule", "decide", "agentOf", "desktop"],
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
