import assert from "node:assert/strict";
import { it } from "node:test";
import type { ArchivedRow } from "@earendil-works/pi-roam/v1";
import type { AgentRow } from "../../shared/agent-row.ts";
import { archiveOf } from "../archive-rows.ts";

const local = (workspace: string, archivedAt: number) =>
	({ workspace, kind: "pi.session", name: workspace, parent: "pi", archivedAt }) as ArchivedRow;
const agent = (id: string, more: Partial<AgentRow> = {}): AgentRow => ({
	id,
	name: id,
	task: "",
	model: "m",
	status: "idle",
	pendingApprovals: 0,
	usageCost: 0,
	createdAt: 1,
	updatedAt: 1,
	...more,
});
const ids = (...args: Parameters<typeof archiveOf>) => archiveOf(...args).map(({ kind, id }) => `${kind} ${id}`);

it("lists Pi's archived sessions and the cloud's archived agents together, newest first", () => {
	const agents = [agent("a1", { archivedAt: 20 }), agent("a2"), agent("a3", { archivedAt: 40 })];
	assert.deepEqual(ids([local("s1", 30), local("s2", 10)], agents, []), [
		"cloud a3",
		"local s1",
		"cloud a1",
		"local s2",
	]);
});

it("shows an agent once, though Pi has an archived session for it", () => {
	const sessions = [
		{ session: "s1", agent: "a1" },
		{ session: "s2", agent: "a2" },
	];
	const agents = [agent("a1", { archivedAt: 20 })];
	assert.deepEqual(ids([local("s1", 21), local("s2", 10)], agents, sessions), ["cloud a1", "local s2"]);
	assert.deepEqual(ids([local("s1", 21)], [], sessions), ["local s1"]);
});

it("leaves out agents that come back with their parent, and those on runners", () => {
	const agents = [
		agent("a1", { archivedAt: 20 }),
		agent("a2", { archivedAt: 20, parentId: "a1" }),
		agent("a3", { archivedAt: 10, parentId: "a4" }),
		agent("a4"),
		agent("a5", { archivedAt: 5, target: "runner:mac" }),
	];
	assert.deepEqual(ids([], agents, []), ["cloud a1", "cloud a3"]);
});
