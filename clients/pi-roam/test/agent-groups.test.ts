import assert from "node:assert/strict";
import { it } from "node:test";
import { groupsOf, matching } from "../agent-groups.ts";
import type { AgentRow } from "../contract.ts";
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
	updatedAt: NOON,
	...more,
});

it("puts agents that need the person first, then those at work, then the rest by day", () => {
	const groups = groupsOf(
		[
			agent("old", 24 * 30),
			agent("week", 24 * 3),
			agent("late", 13),
			agent("early", 2),
			agent("parent", 24 * 30),
			agent("child", 1, { parentId: "parent", status: "running" }),
			agent("asks", 24 * 30, { status: "waiting_approval", pendingApprovals: 1 }),
		],
		NOON,
	);
	assert.deepEqual(
		groups.map((group) => [group.key, group.nodes.map((node) => node.agent.id)]),
		[
			["needsYou", ["asks"]],
			["atWork", ["parent"]],
			["today", ["early"]],
			["yesterday", ["late"]],
			["thisWeek", ["week"]],
			["older", ["old"]],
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
