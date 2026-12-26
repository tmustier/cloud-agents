import assert from "node:assert/strict";
import { it } from "node:test";
import { groupsOf, matching, repositoryNames } from "../agent-groups.ts";
import { landedOf, landingsOf } from "../agent-landing.ts";
import type { AgentLanding, AgentRow } from "../agent-row.ts";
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
			agent("read", 24 * 2, { repo: "o/app" }),
			agent("loose", 5),
			agent("fresh", 2, { repo: "o/site" }),
			agent("fixed", 24 * 30, { pinned: true, status: "running" }),
			agent("parent", 24 * 30, { repo: "o/app" }),
			agent("child", 1, { parentId: "parent", status: "running" }),
			agent("asks", 24 * 30, { needsYou: "question", unread: true, pinned: true, watches }),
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

const landing = (stage: AgentLanding["stage"], more: Partial<AgentLanding> = {}): AgentLanding => ({
	repo: "o/app",
	branch: "fix",
	stage,
	over: stage === "released" || stage === "closed",
	...more,
});

it("keeps a question the person saw among those that need them for three days, counted from when they last looked", () => {
	const asks = { needsYou: "question", repo: "o/app" } as const;
	assert.deepEqual(
		shown([
			agent("seen", 24 * 2, asks),
			agent("left", 24 * 4, asks),
			agent("looked", 24 * 30, { ...asks, seenAt: NOON - HOUR }),
			agent("approval", 24 * 30, { needsYou: "approval" }),
			agent("quiet", 24 * 4, { repo: "o/app", seenAt: NOON - HOUR }),
		]),
		[
			["needsYou", ["seen", "looked", "approval"]],
			["o/app", ["quiet"]],
			["older", ["left"]],
		],
	);
});

it("puts an agent under Done once every branch of its family is as far as it can get", () => {
	const released = [landing("released", { pull: 12 })];
	assert.deepEqual(
		shown([
			agent("released", 24 * 5, { repo: "o/app", landings: released }),
			agent("unread", 1, { repo: "o/app", landings: released, unread: true }),
			agent("asks", 1, { repo: "o/app", landings: released, needsYou: "question" }),
			agent("open", 24 * 5, { repo: "o/app", landings: [...released, landing("open", { branch: "next" })] }),
			agent("parent", 2, { repo: "o/app" }),
			agent("child", 3, { parentId: "parent", landings: [landing("closed", { pull: 3 })] }),
			agent("split", 2, { repo: "o/app", landings: released }),
			agent("behind", 3, { parentId: "split", landings: [landing("merged", { branch: "late" })] }),
			agent("watches", 2, { landings: released, watches: ["https://github.com/o/app/pull/6"] }),
			agent("plain", 2, { repo: "o/app" }),
		]),
		[
			["needsYou", ["asks"]],
			["o/app", ["split", "plain"]],
			["waiting", ["watches"]],
			["done", ["unread", "parent", "released"]],
			["older", ["open"]],
		],
	);
});

it("says how far branches have got: the ones furthest from the end, or how they ended", () => {
	const said = (...landings: AgentLanding[]) => landedOf(landings);
	assert.equal(said(), undefined);
	assert.deepEqual(said(landing("released", { pull: 12 })), { label: "PR 12 released", over: true });
	assert.deepEqual(said(landing("released", { pull: 12 }), landing("released", { pull: 13 })), {
		label: "Released",
		over: true,
	});
	assert.deepEqual(said(landing("merged", { over: true })), { label: "Merged", over: true });
	assert.deepEqual(said(landing("merged", { pull: 4 })), { label: "PR 4 merged, not released", over: false });
	assert.deepEqual(said(landing("closed", { pull: 9 }), landing("merged", { pull: 4, over: true })), {
		label: "PR 4 merged",
		over: true,
	});
	assert.deepEqual(said(landing("released", { pull: 12 }), landing("open", { pull: 7 })), {
		label: "PR 7 open",
		over: false,
	});
	assert.deepEqual(said(landing("open", { pull: 7 }), landing("open", { pull: 8 })), {
		label: "2 PRs open",
		over: false,
	});
	assert.deepEqual(said(landing("open", { pull: 7 }), landing("pushed", { branch: "review-26" })), {
		label: "On review-26, not merged",
		over: false,
	});
	assert.deepEqual(said(landing("pushed", { pull: 5 })), { label: "PR 5 not on the main branch", over: false });
	assert.deepEqual(said(landing("unpushed"), landing("unpushed", { branch: "b" })), {
		label: "2 branches not pushed",
		over: false,
	});
});

it("counts a branch once though an agent and one below it both worked on it", () => {
	const both = [landing("open", { pull: 7 })];
	const family = [agent("parent", 1, { landings: both }), agent("child", 1, { landings: both })];
	assert.deepEqual(landedOf(landingsOf(family)), { label: "PR 7 open", over: false });
});
