import {
	agentKind,
	agentTool,
	arr,
	bool,
	defineFacet,
	described,
	num,
	obj,
	oneOf,
	opt,
	SessionId,
	str,
	Workspace,
} from "@earendil-works/pi-roam/v1";
import { chord } from "@earendil-works/pi-roam/v1/worker";
import { answered, defineTool, getThingWith, thingTools } from "@earendil-works/pi-roam/v1/worker/harness";
import { AgentId, ConnectionId, ConnectionKind, Need, Outcome, Said } from "./contract.ts";

const CONNECTION_FROM = `\`connection\` from ${agentTool(Workspace.name, "things")} with \`kind: "${agentKind(ConnectionKind.name)}"\` (a row's \`thing\`)`;
const AGENT_FROM = "`agent` from `agents` (a row's `agent`) or `start`'s answer";

const INSTRUCTIONS = [
	"Cloud agents are Pi agents that run on Cloudflare, each with a Linux sandbox of its own, and keep working while",
	"this Pi is off. Their models are paid for by their owner, and on GitHub they act as their owner.",
	"",
	"`start` answers at once with `{ agent, session, operation }`. `wait({ agent, operation })` answers `done` with the",
	"agent's answer, `unanswered` with why, or after about 15 seconds `running`: call it again, or go on and look at",
	"`agents` later. A task takes minutes to hours. `send` gives a further message and a new `operation` to wait for.",
	"",
	"A row of `agents` says what the agent does or last said (`activity`) and what it needs from its owner",
	"(`needsYou`): `question` (it asked something; `replies` are likely answers), `failure` (its run failed) or",
	"`approval` (a tool call of its waits for a person's yes). Approvals are people's alone: tell the person, who",
	"decides under the agent's message box.",
	"",
	"Every agent shows as a Pi session (`session`), where people read and steer it. An agent started by another agent",
	"names it in `parent`; its answer goes to that agent, not to the person.",
].join("\n");

const FleetRow = obj({
	agent: described(str(), "The agent's id: what the other tools take as `agent`."),
	name: str(),
	status: described(str(), "`running`, `idle`, `waiting_approval`, `failed` or `stopped`."),
	activity: opt(described(str(), "What it does now, or how its last run ended.")),
	needsYou: opt(Need),
	replies: opt(described(arr(str()), "Answers its owner is likely to give to its question.")),
	unread: opt(described(bool(), "Its last run ended after its owner last looked.")),
	repo: opt(described(str(), "The GitHub repository it started in.")),
	parent: opt(described(str(), "The agent that started it.")),
	session: opt(described(SessionId, "The Pi session that shows it.")),
	access: opt(
		described(
			oneOf("view", "prompt"),
			"On another member's agent: whether you may only read it, or also message it. Absent on the owner's own.",
		),
	),
	approvals: described(num(), "Tool calls of its that wait for a person's approval."),
	cost: described(num(), "What it has cost so far, in dollars at list price."),
	updatedAt: described(num(), "When it last did something, in milliseconds since 1970."),
	archived: bool(),
});

function agents() {
	return defineTool({
		name: "agents",
		description:
			`The cloud agents of a connection you may use (${CONNECTION_FROM}), read from the cloud now, newest first; ` +
			"without `archived`, only those not archived. Each row's fields say what they mean.",
		parameters: obj({ connection: ConnectionId, archived: opt(bool()) }),
		structuredOutputSchema: arr(FleetRow),
		replay: "safe",
		execute: async ({ connection, archived }, _api, context) =>
			answered(
				await chord(async (ctx) => {
					const cloud = await getThingWith(ConnectionKind, connection, "use", ctx);
					const { agents: rows } = await cloud.list({}, ctx);
					const shown = new Map(cloud.sessions.value.map(({ agent, session }) => [agent, session]));
					return rows
						.filter((row) => archived === true || row.archivedAt === undefined)
						.map((row) => {
							const session = shown.get(row.id);
							return {
								agent: row.id,
								name: row.name,
								status: row.status,
								...(row.activity === undefined ? {} : { activity: row.activity }),
								...(row.needsYou === undefined ? {} : { needsYou: row.needsYou }),
								...(row.replies === undefined ? {} : { replies: row.replies }),
								...(row.unread === undefined ? {} : { unread: row.unread }),
								...(row.repo === undefined ? {} : { repo: row.repo }),
								...(row.parentId === undefined ? {} : { parent: row.parentId }),
								...(session === undefined ? {} : { session }),
								...(row.access === undefined ? {} : { access: row.access }),
								approvals: row.pendingApprovals,
								cost: row.usageCost,
								updatedAt: row.updatedAt,
								archived: row.archivedAt !== undefined,
							};
						});
				}, context),
			),
	});
}

function start() {
	return defineTool({
		name: "start",
		description:
			`Starts a cloud agent on \`task\` through a connection you may use (${CONNECTION_FROM}): in a copy of the ` +
			"GitHub repository `repo` (`owner/name`, one its owner can reach), else in an empty folder. It knows nothing " +
			"of your conversation: say in `task` all it needs. `model` is `provider/model`; left out, the owner's default. " +
			"Answers `{ agent, session, operation }` at once.",
		parameters: obj({
			connection: ConnectionId,
			task: Said,
			repo: opt(str({ max: 200 })),
			model: opt(str({ max: 200 })),
			name: opt(str({ max: 200 })),
		}),
		structuredOutputSchema: obj({ agent: str(), session: SessionId, operation: str() }),
		execute: async ({ connection, ...of }, _api, context) =>
			answered(
				await chord(
					async (ctx) => (await getThingWith(ConnectionKind, connection, "use", ctx)).start(of, ctx),
					context,
				),
			),
	});
}

function send() {
	return defineTool({
		name: "send",
		description:
			`Sends a cloud agent (${AGENT_FROM}; ${CONNECTION_FROM}) a message, as its owner's. It reads it when its run ` +
			"ends, or with `steer` during the run. Answers `{ operation }`, the run to `wait` for.",
		parameters: obj({
			connection: ConnectionId,
			agent: AgentId,
			text: Said,
			steer: opt(bool()),
		}),
		structuredOutputSchema: obj({ operation: str() }),
		execute: async ({ connection, ...of }, _api, context) =>
			answered(
				await chord(
					async (ctx) => (await getThingWith(ConnectionKind, connection, "use", ctx)).send(of, ctx),
					context,
				),
			),
	});
}

function wait() {
	return defineTool({
		name: "wait",
		description:
			`Waits about 15 seconds for a run of a cloud agent to end (\`operation\` from \`start\` or \`send\`; ` +
			`${AGENT_FROM}; ${CONNECTION_FROM}). Answers \`{ status, text?, reason? }\`: \`done\` with the agent's ` +
			"answer in `text`, `unanswered` with `reason`, or `running`.",
		parameters: obj({
			connection: ConnectionId,
			agent: AgentId,
			operation: str({ min: 1, max: 300 }),
		}),
		structuredOutputSchema: Outcome,
		replay: "safe",
		execute: async ({ connection, ...of }, _api, context) =>
			answered(
				await chord(
					async (ctx) => (await getThingWith(ConnectionKind, connection, "use", ctx)).wait(of, ctx),
					context,
				),
			),
	});
}

function abort() {
	return defineTool({
		name: "abort",
		description:
			`Stops what a cloud agent does now (${AGENT_FROM}; ${CONNECTION_FROM}). It keeps its sandbox, schedules and ` +
			"watches, and works again at the next message.",
		parameters: obj({ connection: ConnectionId, agent: AgentId }),
		structuredOutputSchema: obj({}),
		execute: async ({ connection, agent }, _api, context) => {
			await chord(
				async (ctx) => (await getThingWith(ConnectionKind, connection, "use", ctx)).abort({ agent }, ctx),
				context,
			);
			return answered({});
		},
	});
}

function stop() {
	return defineTool({
		name: "stop",
		description:
			`Stops a cloud agent (${AGENT_FROM}; ${CONNECTION_FROM}): its run, its sandbox, its schedules and what it ` +
			"watches; with `tree`, also the agents it started. Its conversation and files stay, and a message wakes it.",
		parameters: obj({ connection: ConnectionId, agent: AgentId, tree: opt(bool()) }),
		structuredOutputSchema: obj({}),
		execute: async ({ connection, ...of }, _api, context) => {
			await chord(
				async (ctx) => (await getThingWith(ConnectionKind, connection, "use", ctx)).stop(of, ctx),
				context,
			);
			return answered({});
		},
	});
}

export default defineFacet((_host, self) => {
	thingTools(self, ConnectionKind, {
		description:
			"Cloud agents: Pi agents on Cloudflare that work while this Pi is off. List, start, message and stop them.",
		instructions: INSTRUCTIONS,
		tools: () => [agents(), start(), send(), wait(), abort(), stop()],
	});
});
