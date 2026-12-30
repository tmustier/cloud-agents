import assert from "node:assert/strict";
import { it } from "node:test";
import type { AgentRow } from "../../cloud/contract.ts";
import { type AgentNode, ancestorsOf, canArchive, treeOf, withLive } from "../agent-tree.ts";

const row = (id: string, createdAt: number, more: Partial<AgentRow> = {}): AgentRow => ({
	id,
	name: id,
	task: "",
	model: "m",
	status: "idle",
	pendingApprovals: 0,
	usageCost: 0,
	createdAt,
	updatedAt: createdAt,
	...more,
});
const names = (nodes: readonly AgentNode[]): unknown[] => nodes.map((n) => [n.agent.id, ...names(n.children)]);

it("puts children under their parent in starting order, and the last active family at the top", () => {
	const agents = [
		row("old", 1),
		row("new", 5),
		row("second", 4, { parentId: "old" }),
		row("first", 2, { parentId: "old" }),
		row("grandchild", 6, { parentId: "first" }),
	];
	assert.deepEqual(names(treeOf(agents)), [["old", ["first", ["grandchild"]], ["second"]], ["new"]]);
	assert.deepEqual(ancestorsOf(agents, "grandchild"), ["first", "old"]);
});

it("keeps every agent once when a parent is gone or parents form a loop", () => {
	const agents = [
		row("orphan", 3, { parentId: "gone" }),
		row("self", 4, { parentId: "self" }),
		row("a", 1, { parentId: "b" }),
		row("b", 2, { parentId: "a" }),
	];
	assert.deepEqual(names(treeOf(agents)), [["self"], ["orphan"], ["a", ["b"]]]);
	assert.deepEqual(ancestorsOf(agents, "a"), ["b"]);
});

it("takes a run's state from the live stream, but not a stopped agent's", () => {
	const agents = [row("a", 1), row("b", 2, { status: "stopped" })];
	assert.equal(withLive(agents, { id: "a", busy: true })[0]?.status, "running");
	assert.equal(withLive(agents, { id: "b", busy: true })[1]?.status, "stopped");
});

it("lets a group be archived once nothing in it is busy", () => {
	const agents = (status: string) => [
		row("p", 1),
		row("c", 2, { parentId: "p" }),
		row("g", 3, { parentId: "c", status }),
		row("other", 4, { status: "running" }),
	];
	assert.equal(canArchive(agents("idle"), "p"), true);
	assert.equal(canArchive(agents("running"), "p"), false);
	assert.equal(canArchive(agents("waiting_approval"), "c"), false);
	assert.equal(canArchive(agents("idle"), "other"), false);
});
