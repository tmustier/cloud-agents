import assert from "node:assert/strict";
import { it } from "node:test";
import { groupsOf, hold, isAwaiting, matching, signOf } from "../shared/agent-groups.ts";
import { landedOf, landingsOf } from "../shared/agent-landing.ts";
import type { AgentLanding, AgentRow } from "../shared/agent-row.ts";
import type { AgentNode } from "../shared/agent-tree.ts";
import { modelName } from "../shared/model-name.ts";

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

const ids = (nodes: readonly AgentNode[]) => nodes.map((node) => node.agent.id);
const shown = (agents: readonly AgentRow[]) =>
	groupsOf(agents, NOON).map(({ kind, project, nodes, resting }) => [
		project?.name ?? kind,
		ids(nodes),
		...(resting.length > 0 ? [ids(resting)] : []),
	]);

const APP = { project: { id: "1", name: "App" }, repo: "o/app" } as const;

it("keeps every agent under its project whatever it does, the one written to last first among equals", () => {
	const app = APP;
	const watches = ["https://github.com/o/r/pull/6"];
	assert.deepEqual(
		shown([
			agent("read", 2, app),
			agent("read-asked", 48, { ...app, askedAt: NOON - HOUR }),
			agent("works", 3, { ...app, status: "running" }),
			agent("works-asked", 48, { ...app, status: "running", askedAt: NOON - HOUR }),
			agent("unread", 24 * 30, { ...app, unread: true }),
			agent("asks", 24, { ...app, needsYou: "question", unread: true }),
			agent("failed", 20, { ...app, needsYou: "failure" }),
			agent("watches", 5, { ...app, watches }),
			agent("quiet", 24 * 30, app),
			agent("keeper", 24 * 30, { ...app, watches }),
			agent("loose", 5, { repo: "o/other" }),
			agent("fixed", 24 * 30, { pinned: true, status: "running" }),
			agent("gone", 1, { archivedAt: NOON, needsYou: "failure" }),
		]),
		[
			["pinned", ["fixed"]],
			[
				"App",
				["failed", "asks", "unread", "works-asked", "works", "watches", "read-asked", "read"],
				["keeper", "quiet"],
			],
			["project", ["loose"]],
			["archived", ["gone"]],
		],
	);
});

it("marks an agent at rest as waiting when what wakes it comes once, not when it is a standing job", () => {
	const once = { id: "s1", time: { once: NOON + HOUR }, message: "Look again", nextAt: NOON + HOUR };
	const daily = { id: "s2", time: { at: "08:00", timeZone: "Europe/London" }, message: "Sum up", nextAt: NOON };
	const commit = ["https://github.com/o/r/commit/4416b93a1c0de5f2b7a9d3e8c6f1a0b4d2e7c9f1"];
	const worker = ["https://dash.cloudflare.com/?to=/:account/workers/services/view/api/production/issues"];
	const mark = (more: Partial<AgentRow>, below: Partial<AgentRow> = {}) => {
		const [node] = groupsOf([agent("a", 1, more), agent("b", 1, { parentId: "a", ...below })], NOON).flatMap(
			({ nodes }) => nodes,
		);
		assert.ok(node);
		return [signOf(node), isAwaiting(node)];
	};
	assert.deepEqual(mark({ watches: commit }), ["waiting", true]);
	assert.deepEqual(mark({ schedules: [once] }), ["waiting", true]);
	assert.deepEqual(mark({}, { watches: commit }), ["waiting", true]);
	assert.deepEqual(mark({ watches: commit, unread: true }), ["unread", true]);
	assert.deepEqual(mark({ watches: commit }, { status: "running" }), ["working", true]);
	assert.deepEqual(mark({ watches: commit, needsYou: "question" }), ["needsYou", true]);
	const retry = { at: NOON, why: "Rate limited" };
	assert.deepEqual(mark({ status: "running", retry }), ["retrying", false]);
	assert.deepEqual(mark({ status: "running" }, { status: "running", retry }), ["retrying", false]);
	assert.deepEqual(mark({ watches: worker }), ["none", false]);
	assert.deepEqual(mark({ schedules: [daily] }), ["none", false]);
});

it("puts an agent whose next schedule is days off with the quiet ones at once, until it has news", () => {
	const DAY = 24 * HOUR;
	const inAMonth = { id: "s1", time: { once: NOON + 30 * DAY }, message: "Look again", nextAt: NOON + 30 * DAY };
	const tomorrow = { id: "s2", time: { once: NOON + DAY }, message: "Look again", nextAt: NOON + DAY };
	const weekly = { id: "s3", time: { everyMinutes: 7 * 24 * 60 }, message: "Sum up", nextAt: NOON + 6 * DAY };
	const watches = ["https://github.com/o/r/pull/6"];
	assert.deepEqual(
		shown([
			agent("month", 1, { ...APP, schedules: [inAMonth] }),
			agent("weekly", 1, { ...APP, schedules: [weekly] }),
			agent("tomorrow", 1, { ...APP, schedules: [tomorrow] }),
			agent("both", 1, { ...APP, schedules: [inAMonth, tomorrow] }),
			agent("watches-too", 1, { ...APP, schedules: [inAMonth], watches }),
			agent("woke", 1, { ...APP, schedules: [inAMonth], unread: true }),
			agent("asks", 1, { ...APP, schedules: [inAMonth], needsYou: "question" }),
		]),
		[["App", ["asks", "woke", "tomorrow", "both", "watches-too"], ["month", "weekly"]]],
	);
});

it("places a family by what one below needs, and pins it with one below", () => {
	assert.deepEqual(
		shown([
			agent("other", 1),
			agent("parent", 24 * 30),
			agent("child", 24 * 30, { parentId: "parent", needsYou: "approval" }),
			agent("top", 2),
			agent("below", 1, { parentId: "top", pinned: true }),
		]),
		[
			["pinned", ["top"]],
			["project", ["parent", "other"]],
		],
	);
});

it("leaves the agent on screen where it was when it is read, and lets news move it up", () => {
	const before = [agent("other", 1, { status: "running" }), agent("open", 2, { unread: true })];
	const held = hold(before, "open");
	const read = [agent("other", 1, { status: "running" }), agent("open", 2)];
	const order = (agents: readonly AgentRow[], of?: typeof held) =>
		groupsOf(agents, NOON, of).map(({ nodes }) => ids(nodes));
	assert.deepEqual(order(read, held), [["open", "other"]]);
	assert.deepEqual(order(read), [["other", "open"]]);
	const asks = [agent("other", 1, { unread: true }), agent("open", 2, { needsYou: "question" })];
	assert.deepEqual(order(asks, held), [["open", "other"]]);
});

it("finds agents by their project", () => {
	const agents = [agent("one", 1, APP), agent("two", 2, { project: { id: "2", name: "Site" } })];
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
			"antigravity/default",
			"openai/gpt-6.3-astra",
			"x/claude-opus-5-20260101",
		].map(modelName),
		["Claude Sonnet 5.5", "Gemini 4 Neon Medium", "Antigravity", "GPT 6.3 Astra", "Claude Opus 5 20260101"],
	);
});

it("keeps what other members shared in a group of its own", () => {
	assert.deepEqual(
		shown([
			agent("mine", 1, APP),
			agent("theirs", 2, { ...APP, owner: "bob", access: "view" }),
			agent("busy", 3, { owner: "bob", access: "prompt", status: "running" }),
			agent("below", 1, { owner: "bob", access: "prompt", parentId: "busy" }),
		]),
		[
			["App", ["mine"]],
			["shared", ["busy", "theirs"]],
		],
	);
});

const landing = (stage: AgentLanding["stage"], more: Partial<AgentLanding> = {}): AgentLanding => ({
	...APP,
	branch: "fix",
	stage,
	over: stage === "released" || stage === "closed",
	...more,
});

it("keeps a question in sight until it is answered, however long ago it was asked", () => {
	const asks = { needsYou: "question", ...APP } as const;
	assert.deepEqual(
		shown([
			agent("seen", 24 * 2, asks),
			agent("left", 24 * 4, asks),
			agent("looked", 24 * 30, { ...asks, seenAt: NOON - HOUR }),
			agent("approval", 24 * 40, { needsYou: "approval", ...APP }),
		]),
		[["App", ["seen", "left", "looked", "approval"]]],
	);
});

it("rests an agent once every branch of its family is as far as it can get, unless it has news or waits for some", () => {
	const app = APP;
	const landings = [landing("released", { pull: 12 })];
	assert.deepEqual(
		shown([
			agent("released", 1, { ...app, landings }),
			agent("unread", 2, { ...app, landings, unread: true }),
			agent("watches", 3, { ...app, landings, watches: ["https://github.com/o/app/pull/6"] }),
			agent("split", 4, { ...app, landings }),
			agent("behind", 4, { parentId: "split", landings: [landing("merged", { branch: "late" })] }),
		]),
		[["App", ["unread", "watches", "split"], ["released"]]],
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
