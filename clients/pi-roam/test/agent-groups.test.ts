import assert from "node:assert/strict";
import { it } from "node:test";
import { groupsOf, matching, repositoryNames } from "../agent-groups.ts";
import type { AgentRow } from "../agent-row.ts";
import { modelName } from "../model-name.ts";

const NOON = new Date(2026, 11, 22, 12).getTime();
const HOUR = 3_600_000;

const agent = (id: string, hoursAgo: number, more: Partial<AgentRow> = {}): AgentRow => ({
	id,
	name: id,
	task: "",
	model: "",
	status: "idle",
	pendingApprovals: 0,
	usageCost: 0,
	createdAt: NOON - hoursAgo * HOUR,
	updatedAt: NOON - hoursAgo * HOUR,
	...more,
});

const shown = (agents: readonly AgentRow[]) =>
	groupsOf(agents, NOON).map(({ kind, repo, nodes }) => [repo ?? kind, nodes.map((node) => node.agent.id)]);

it("puts what waits for the person first, repositories in the middle and what is over last", () => {
	const watches = ["https://github.com/o/r/pull/6"];
	assert.deepEqual(
		shown([
			agent("quiet", 24 * 30, { repo: "o/app" }),
			agent("read", 24 * 3, { repo: "o/app" }),
			agent("loose", 5),
			agent("fresh", 2, { repo: "o/site" }),
			agent("fixed", 24 * 30, { pinned: true, status: "running" }),
			agent("parent", 24 * 30, { repo: "o/app" }),
			agent("child", 1, { parentId: "parent", status: "running" }),
			agent("asks", 24 * 30, { needsYou: "question", pinned: true, watches }),
			agent("waits", 1, { watches, unread: true }),
			agent("gone", 1, { archivedAt: NOON, needsYou: "failure" }),
		]),
		[
			["needsYou", ["asks"]],
			["pinned", ["fixed"]],
			["atWork", ["parent"]],
			["o/site", ["fresh"]],
			["repository", ["loose"]],
			["o/app", ["read"]],
			["waiting", ["waits"]],
			["older", ["quiet"]],
			["archived", ["gone"]],
		],
	);
});

it("shows an agent among those that need the person when one below it does, and keeps an unread one out of Older", () => {
	assert.deepEqual(
		shown([
			agent("parent", 24 * 30),
			agent("child", 24 * 30, { parentId: "parent", needsYou: "approval" }),
			agent("unread", 24 * 30, { unread: true, repo: "o/app" }),
		]),
		[
			["needsYou", ["parent"]],
			["o/app", ["unread"]],
		],
	);
});

it("moves a family up when an agent below is pinned", () => {
	const agents = [agent("parent", 2), agent("child", 1, { parentId: "parent", pinned: true })];
	assert.deepEqual(shown(agents), [["pinned", ["parent"]]]);
});

it("names a repository without its owner unless two share the name", () => {
	const agents = ["o/app", "p/app", "o/site"].map((repo) => agent(repo, 1, { repo }));
	assert.deepEqual(
		[...repositoryNames(agents)],
		[
			["o/app", "o/app"],
			["p/app", "p/app"],
			["o/site", "site"],
		],
	);
});

it("finds agents by every word, in their name or task", () => {
	const agents = [agent("fix-login", 1, { task: "Repair the flaky test" }), agent("fix-logout", 2)];
	assert.deepEqual(
		matching(agents, "LOGIN flaky").map((one) => one.id),
		["fix-login"],
	);
});

it("names models in words", () => {
	assert.deepEqual(
		[
			"anthropic/claude-sonnet-5-5",
			"agy/gemini-4-neon-medium",
			"openai/gpt-6.3-astra",
			"x/claude-opus-5-20260101",
		].map(modelName),
		["Claude Sonnet 5.5", "Gemini 4 Neon Medium", "GPT 6.3 Astra", "Claude Opus 5 20260101"],
	);
});

it("keeps what other members shared in a group of its own, whatever its state", () => {
	assert.deepEqual(
		shown([
			agent("mine", 1, { repo: "o/app" }),
			agent("theirs", 2, { repo: "o/app", owner: "bob", access: "view" }),
			agent("busy", 3, { owner: "bob", access: "prompt", status: "running" }),
			agent("below", 1, { owner: "bob", access: "prompt", parentId: "busy" }),
		]),
		[
			["o/app", ["mine"]],
			["shared", ["busy", "theirs"]],
		],
	);
});
