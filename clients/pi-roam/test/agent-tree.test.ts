import assert from "node:assert/strict";
import { it } from "node:test";
import { type AgentNode, ancestorsOf, canArchive, markOf, treeOf, withLive } from "../agent-tree.ts";
import type { AgentRow } from "../contract.ts";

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

it("puts children under their parent in starting order, and the newest at the top", () => {
	const agents = [
		row("old", 1),
		row("new", 5),
		row("second", 4, { parentId: "old" }),
		row("first", 2, { parentId: "old" }),
		row("grandchild", 6, { parentId: "first" }),
	];
	assert.deepEqual(names(treeOf(agents)), [["new"], ["old", ["first", ["grandchild"]], ["second"]]]);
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

it("marks a folded parent with what its children need", () => {
	const mark = (child: Partial<AgentRow>, folded: boolean) => {
		const [node] = treeOf([row("p", 1), row("c", 2, { parentId: "p", ...child })]);
		assert.ok(node);
		return markOf(node, folded);
	};
	assert.deepEqual(mark({ status: "running", pendingApprovals: 2 }, true), { kind: "approval", count: 2 });
	assert.deepEqual(mark({ status: "running" }, true), { kind: "running" });
	assert.deepEqual(mark({ status: "failed" }, true), { kind: "failed" });
	const watches = ["https://github.com/o/r/pull/6"];
	assert.deepEqual(mark({ watches }, true), { kind: "watching" });
	const schedules = [{ id: "s1", time: { everyMinutes: 5 }, message: "", nextAt: 1 }];
	assert.deepEqual(mark({ watches, schedules }, true), { kind: "scheduled" });
	assert.deepEqual(mark({ status: "running", watches }, true), { kind: "running" });
	assert.deepEqual(mark({ status: "running", pendingApprovals: 2 }, false), { kind: "none" });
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
