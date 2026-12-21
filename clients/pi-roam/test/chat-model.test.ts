import assert from "node:assert/strict";
import { it } from "node:test";
import { gist, joinKnown, type Known, rowsOf, trimmed, withPage } from "../chat-model.ts";
import { IDLE, type TimelineEntry } from "../timeline.ts";

const said = (id: number, role: "user" | "assistant", text: string): TimelineEntry => ({
	id,
	role,
	parts: [{ type: "text", text }],
});
const call: TimelineEntry = {
	id: 2,
	role: "assistant",
	parts: [{ type: "tool_call", callId: "c", name: "bash", arguments: { command: "ls\npwd" } }],
};

it("joins a call with its result, and draws no row for the result", () => {
	const rows = rowsOf(
		[
			said(1, "user", "go"),
			call,
			{
				id: 3,
				role: "tool",
				clipped: true,
				parts: [{ type: "tool_result", callId: "c", name: "bash", text: "a.txt", isError: false }],
			},
			said(4, "assistant", "done"),
		],
		IDLE,
	);
	assert.deepEqual(
		rows.map((row) => row.kind),
		["message", "call", "answer"],
	);
	const row = rows[1];
	assert.ok(row?.kind === "call");
	assert.deepEqual([row.status, row.output, row.clippedIn], ["done", "a.txt", [3]]);
	assert.equal(gist(row.arguments), "ls");
});

it("shows a running call's output, and the answer being written", () => {
	const rows = rowsOf([call], {
		...IDLE,
		busy: true,
		tools: [{ callId: "c", name: "bash", status: "running", output: "a" }],
		partial: [{ type: "text", text: "so" }],
	});
	assert.ok(rows[0]?.kind === "call" && rows[0].status === "running" && rows[0].output === "a");
	assert.ok(rows[1]?.kind === "answer" && rows[1].writing);
});

it("shows a call the run left without a result as failed", () => {
	const row = rowsOf([call], IDLE)[0];
	assert.ok(row?.kind === "call" && row.status === "failed");
});

it("keeps the entries it knows while nothing between them and the feed's is missing", () => {
	const ids = (known: Known) => [known.entries.map((entry) => entry.id), known.earlier];
	const known = withPage({ entries: [said(3, "user", "c")], earlier: 2 }, { entries: [said(1, "user", "a")] });
	assert.deepEqual(ids(joinKnown(known, { entries: [said(4, "user", "d")], earlier: 3 })), [[1, 3, 4], undefined]);
	assert.deepEqual(ids(joinKnown(known, { entries: [said(90, "user", "z")], earlier: 80 })), [[90], 80]);
});

it("trims a timeline to its newest entries, by count and by size", () => {
	const timeline = { entries: [1, 2, 3, 4].map((id) => said(id, "user", "x".repeat(100))), live: IDLE };
	const ids = (most: number, chars: number) => {
		const cut = trimmed(timeline, most, chars);
		return [cut.entries.map((entry) => entry.id), cut.earlier];
	};
	assert.deepEqual(ids(2, 10_000), [[3, 4], 2]);
	assert.deepEqual(ids(9, 10), [[4], 3]);
	assert.deepEqual(ids(9, 10_000), [[1, 2, 3, 4], undefined]);
});

it("names the agent a message came from, without the routing line above it", () => {
	const text = "[source=agent author=a1 requester=a1]\n\ncheck the docs";
	const from = (entry: Partial<TimelineEntry>) => {
		const row = rowsOf([{ ...said(1, "user", text), ...entry }], IDLE, new Map([["a1", "Release"]]))[0];
		assert.ok(row?.kind === "message");
		return [row.from, row.text];
	};
	assert.deepEqual(from({ source: "agent", author: "a1" }), ["Release", "check the docs"]);
	assert.deepEqual(from({ source: "user", author: "tmustier" }), ["tmustier", text]);
});
