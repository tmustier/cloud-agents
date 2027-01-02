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

export type { CloudSession };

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

/** One answer an agent offers to a question of its own. */
export const AskOption = obj({
	label: str(),
	/** What it is like and what speaks for it. */
	about: opt(str()),
	/** What it costs or risks, besides the work it takes. */
	against: opt(str()),
	/** What picking it sets off. */
	effect: opt(str()),
});

/** A question an agent put to its owner (`ask_owner`) that has no answer yet. */
export const AskRow = obj({
	id: str(),
	question: str(),
	/** Why the agent asks, or why it would pick what it would. */
	why: opt(str()),
	/** None: a question that only words answer. */
	options: arr(AskOption),
	/** The label of the option the agent would take. */
	pick: opt(str()),
	/** Any number of the options can be chosen; `picks` are those the agent would take. */
	multiple: opt(bool()),
	picks: opt(arr(str())),
	/** It wants a secret, a sign-in or a page filled in, which the web page's own card does: `answer` can't. */
	form: opt(oneOf("secret", "connect", "fill")),
	at: num(),
});
export type AskRow = Static<typeof AskRow>;

/** The steps of what an agent is doing (`plan`), the first `done` of them finished. */
export const PlanRow = obj({ steps: arr(str()), done: num() });
export type PlanRow = Static<typeof PlanRow>;

/** One of the things an agent's conversation is about (`where_it_stands`), and where it stands. */
export const TopicRow = obj({ title: str(), state: oneOf("yours", "open", "later", "done"), note: opt(str()) });
export type TopicRow = Static<typeof TopicRow>;

/**
 * What an agent needs from its owner: a yes to a tool call, an answer to what it asked, or a look at a run that failed.
 */
export const Need = oneOf("approval", "question", "failure");

export const AgentRow = obj({
	id: str(),
	name: str(),
	task: str(),
	model: str(),
	status: str(),
	activity: opt(str()),
	parentId: opt(str()),
	/** `start:<parent>:<callId>` when an `agent_start` call made it. */
	requestId: opt(str()),
	target: opt(str()),
	watches: opt(arr(str())),
	schedules: opt(arr(ScheduleRow)),
	pendingApprovals: num(),
	usageCost: num(),
	createdAt: num(),
	updatedAt: num(),
	archivedAt: opt(num()),
	/** The GitHub repository it started in, `owner/name`. */
	repo: opt(str()),
	/** Its last run ended after its owner last looked. */
	unread: opt(bool()),
	/** The newest entry of its last run, which `needsYou` and `replies` are about. */
	saidThrough: opt(num()),
	needsYou: opt(Need),
	/** Answers its owner is likely to give, the likeliest first. */
	replies: opt(arr(str())),
	/** What it asks its owner and has no answer to yet. */
	asks: opt(arr(AskRow)),
	plan: opt(PlanRow),
	/** What its conversation is about, as of `at`. */
	topics: opt(obj({ list: arr(TopicRow), at: num() })),
	pinned: opt(bool()),
	pinOrder: opt(num()),
	/** Its owner put it out of sight `at` this time, `until` that one or until it has something new. */
	later: opt(obj({ at: num(), until: opt(num()) })),
	needsAt: opt(num()),
	saidAt: opt(num()),
	/** When the person last wrote to it. */
	askedAt: opt(num()),
	owner: opt(str()),
	/** Who besides its owner reaches it; left out when nobody does. */
	sharing: opt(oneOf("private", "view", "prompt")),
	/** What the reader may do with it, on another member's agent only. */
	access: opt(oneOf("view", "prompt")),
});
export type AgentRow = Static<typeof AgentRow>;

/** How a run ended, or that it still goes on. */
export const Outcome = obj({
	status: oneOf("running", "done", "unanswered"),
	/** The agent's answer, once `done`. */
	text: opt(str()),
	/** Why there is none, once `unanswered`. */
	reason: opt(str()),
});
export type Outcome = Static<typeof Outcome>;

/** A task or a message for an agent. */
export const Said = str({ min: 1, max: 100_000 }); // agent-default (not a user rule): 2026-12-26
/** An agent's id. */
export const AgentId = str({ min: 1, max: 100 });

/** An answer to one of an agent's questions, by the question's `id`. */
export const AskAnswer = obj({ id: str({ min: 1, max: 200 }), text: str({ min: 1, max: 4000 }) });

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
		/** Asks the Worker now. Answers its agents, newest first, which `agents` then holds too. */
		list: method(obj({}), obj({ agents: arr(AgentRow) })),
		/**
		 * Starts an agent on a task: in a GitHub repository (`owner/name`), else in an empty folder of its own. `model`
		 * is the Worker's name for one, `provider/model`. Answers the agent, the Pi session showing it and the run to
		 * `wait` for.
		 */
		start: method(
			obj({ task: Said, repo: opt(str({ max: 200 })), model: opt(str({ max: 200 })), name: opt(str({ max: 200 })) }),
			obj({ agent: str(), session: SessionId, operation: str() }),
		),
		/** Sends an agent a message, read when its run ends or, with `steer`, during it. Answers the run to `wait` for. */
		send: method(obj({ agent: AgentId, text: Said, steer: opt(bool()) }), obj({ operation: str() })),
		/** Waits a few seconds for a run to end. */
		wait: method(obj({ agent: AgentId, operation: str({ min: 1, max: 300 }) }), Outcome),
		/**
		 * Answers questions of an agent (a row's `asks`), each by its `id`, as its owner. Answers the run to `wait` for.
		 * The Worker refuses the whole call when one of them is not open any more.
		 */
		answer: method(obj({ agent: AgentId, answers: arr(AskAnswer, { min: 1, max: 10 }) }), obj({ operation: str() })),
		/** Closes questions of an agent without an answer. It learns of that with its owner's next message. */
		skip: method(obj({ agent: AgentId, ids: arr(str({ min: 1, max: 200 }), { min: 1, max: 10 }) })),
		/**
		 * An address at this Pi, for the caller's sign-in and an hour, that serves a file an agent sent (`send_file`) or was
		 * sent, by the `fileId` its tool answered with: for a picture's or a recording's `src`. `as: "page"` serves a web
		 * page as the Worker frames it for a conversation, with the look and the `pi` it promises agents, for a frame.
		 */
		fileUrl: method(
			obj({ workspace: WorkspaceId, agent: AgentId, id: str({ min: 1, max: 200 }), as: opt(oneOf("page")) }),
			obj({ url: str() }),
		),
		/** Stops what an agent does now. It stays ready for the next message. */
		abort: method(obj({ agent: AgentId })),
		/** Stops an agent, its sandbox, its schedules and its watches, with `tree` also those of the agents it started. */
		stop: method(obj({ agent: AgentId, tree: opt(bool()) })),
		/** Its owner has seen an agent's conversation up to entry `through` (a row's `saidThrough`); 0 marks it unread. */
		seen: method(obj({ agent: AgentId, through: num() })),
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
			obj({
				workspace: WorkspaceId,
				agent: str({ max: 100 }),
				channel: oneOf("stream", "control"),
				wake: opt(bool()),
			}),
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
			gives: ["url", "hasToken", "error", "agents", "approvals", "refreshedAt", "sessions", "refresh", "list"],
			atLeast: viewer,
		},
		use: {
			label: messages.message("tickUse"),
			gives: [
				"read",
				"restore",
				"unwatch",
				"unschedule",
				"decide",
				"agentOf",
				"desktop",
				"start",
				"send",
				"answer",
				"skip",
				"fileUrl",
				"wait",
				"abort",
				"stop",
				"seen",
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
