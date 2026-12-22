import assert from "node:assert/strict";
import { it } from "node:test";
import { didOf, gist, joinKnown, type Known, rowsOf, sentRow, trimmed, withPage, withSteps } from "../chat-model.ts";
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
	assert.deepEqual(from({ source: "user", author: "tmustier" }), [undefined, text]);
});

it("joins the steps between two answers, under a key that lasts as steps join", () => {
	const more: TimelineEntry = {
		id: 3,
		role: "assistant",
		parts: [
			{ type: "thinking", text: "hm" },
			{ type: "tool_call", callId: "d", name: "agent_start", arguments: {} },
		],
	};
	const before = withSteps(rowsOf([said(1, "user", "go"), call], IDLE));
	const after = withSteps(rowsOf([said(1, "user", "go"), call, more, said(4, "assistant", "done")], IDLE));
	assert.deepEqual(
		after.map((row) => row.kind),
		["message", "steps", "answer"],
	);
	assert.equal(after[1]?.key, before[1]?.key);
	assert.ok(after[1]?.kind === "steps");
	assert.deepEqual(didOf(after[1].steps), { ran: 1, read: 0, edited: 0, used: 1, failed: 2 });
});

it("tells a child's report from a message, and names a person only among several", () => {
	const entry = (id: number, author: string, text: string, source = "user"): TimelineEntry => ({
		...said(id, "user", text),
		author,
		source,
	});
	const report = entry(
		2,
		"k",
		'[source=child_result author=k requester=me]\n\nChild agent "kid" (k-1) finished operation task:k-1:\n\nall good',
		"child_result",
	);
	const [mine, child] = rowsOf([entry(1, "me", "go"), report], IDLE);
	assert.ok(mine?.kind === "message" && mine.from === undefined);
	assert.deepEqual(child, { kind: "report", key: "2", name: "kid", failed: false, text: "all good" });
	const [first] = rowsOf([entry(1, "me", "go"), entry(3, "you", "wait")], IDLE);
	assert.ok(first?.kind === "message" && first.from === "me");
});

it("a tool its agent's stop interrupted did not fail", () => {
	const statuses = [
		"line 1\n\n<harness>\n[error] Tool bash was aborted\n</harness>",
		"no such file\n\n<harness>\n[error] Command exited with code 1\n</harness>",
	].map((text) => {
		const [row] = rowsOf(
			[
				{
					id: 1,
					role: "assistant",
					parts: [{ type: "tool_call", callId: "c", name: "bash", arguments: { command: "ls" } }],
				},
				{ id: 2, role: "tool", parts: [{ type: "tool_result", callId: "c", name: "bash", text, isError: true }] },
			],
			IDLE,
		);
		return row?.kind === "call" ? row.status : undefined;
	});
	assert.deepEqual(statuses, ["stopped", "failed"]);
});

it("shows a message from another client as its author wrote it", () => {
	const file = { id: "f", name: "a.txt", contentType: "text/plain", size: 1 };
	const list = "Attached files (use read_file_ref with the fileId to inspect or save to your sandbox):\n- fileId=f";
	const mine = sentRow(
		{ id: 3, model: [{ content: `hi\n\n${list}` }] },
		{ source: "user", author: "t", files: [file] },
	);
	assert.ok(mine?.kind === "message");
	assert.deepEqual([mine.text, mine.files], ["hi", [file]]);
	const child = 'Child agent "Bo" (b-1) finished operation o:\n\nAll done';
	const envelope = "[source=child_result author=b-1 requester=t]";
	const report = sentRow({ id: 4, model: [{ content: `${envelope}\n\n${child}` }] }, { source: "child_result" });
	assert.ok(report?.kind === "report");
	assert.deepEqual([report.name, report.text], ["Bo", "All done"]);
});
