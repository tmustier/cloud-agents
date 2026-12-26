import assert from "node:assert/strict";
import { it } from "node:test";
import { groupsOf, matching } from "../agent-groups.ts";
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
	groupsOf(agents, NOON).map(({ kind, project, nodes }) => [
		project?.name ?? kind,
		nodes.map((node) => node.agent.id),
	]);

const app = { id: "1", name: "App" };
const site = { id: "2", name: "Site" };

it("puts what waits for the person first, projects in the middle and what is over last", () => {
	const watches = ["https://github.com/o/r/pull/6"];
	assert.deepEqual(
		shown([
			agent("quiet", 24 * 30, { project: app }),
			agent("read", 24 * 3, { project: app, repo: "o/app" }),
			agent("loose", 5, { repo: "o/other" }),
			agent("fresh", 2, { project: site }),
			agent("fixed", 24 * 30, { pinned: true, status: "running" }),
			agent("parent", 24 * 30, { project: app }),
			agent("child", 1, { parentId: "parent", status: "running" }),
			agent("asks", 24 * 30, { needsYou: "question", pinned: true, watches }),
			agent("waits", 1, { watches, unread: true }),
			agent("gone", 1, { archivedAt: NOON, needsYou: "failure" }),
		]),
		[
			["needsYou", ["asks"]],
			["pinned", ["fixed"]],
			["atWork", ["parent"]],
			["Site", ["fresh"]],
			["project", ["loose"]],
			["App", ["read"]],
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
			agent("unread", 24 * 30, { unread: true, project: app }),
		]),
		[
			["needsYou", ["parent"]],
			["App", ["unread"]],
		],
	);
});

it("moves a family up when an agent below is pinned", () => {
	const agents = [agent("parent", 2), agent("child", 1, { parentId: "parent", pinned: true })];
	assert.deepEqual(shown(agents), [["pinned", ["parent"]]]);
});

it("finds agents by their project", () => {
	const agents = [agent("one", 1, { project: app }), agent("two", 2, { project: site })];
	assert.deepEqual(
		matching(agents, "site").map((one) => one.id),
		["two"],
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
			agent("mine", 1, { project: app }),
			agent("theirs", 2, { project: app, owner: "bob", access: "view" }),
			agent("busy", 3, { owner: "bob", access: "prompt", status: "running" }),
			agent("below", 1, { owner: "bob", access: "prompt", parentId: "busy" }),
		]),
		[
			["App", ["mine"]],
			["shared", ["busy", "theirs"]],
		],
	);
});
