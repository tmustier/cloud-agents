import assert from "node:assert/strict";
import { it } from "node:test";
import {
	didOf,
	gist,
	joinKnown,
	type Known,
	newsOf,
	queuedRow,
	rowsOf,
	sentRow,
	trimmed,
	withPage,
	withSteps,
	withTurns,
} from "../shared/chat-model.ts";
import { IDLE, type TimelineEntry } from "../shared/timeline.ts";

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
				parts: [{ type: "tool_result", callId: "c", name: "bash", text: "a.txt", isError: false, clipped: true }],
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

it("keeps a reused provider call id with its own result and its own approval receipt", () => {
	const result = (id: number, text: string): TimelineEntry => ({
		id,
		role: "tool",
		parts: [{ type: "tool_result", callId: "c", name: "bash", text, isError: text === "refused" }],
	});
	const shown = rowsOf(
		[result(1, "earlier"), call, result(3, "refused"), { ...call, id: 4 }, result(5, "sent"), { ...call, id: 6 }],
		{ ...IDLE, busy: true, tools: [{ callId: "c", name: "bash", status: "parked", output: "" }] },
	);
	assert.deepEqual(
		shown.flatMap((row) => (row.kind === "call" ? [[row.key, row.resultEntry, row.output, row.status]] : [])),
		[
			["1-0", 1, "earlier", "done"],
			["2-0", 3, "refused", "failed"],
			["4-0", 5, "sent", "done"],
			["6-0", undefined, "", "parked"],
		],
	);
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

it("says of an interrupted answer that it was cut off, at its last words, unless a stop says so below", () => {
	const cut: TimelineEntry = {
		id: 3,
		role: "assistant",
		cut: true,
		parts: [
			{ type: "text", text: "First I looked." },
			{ type: "text", text: "Then I began to wri" },
		],
	};
	const rows = rowsOf([said(1, "user", "go"), cut, said(4, "assistant", "Then I began to write. Done.")], IDLE);
	const answers = rows.flatMap((row) => (row.kind === "answer" ? [row.cut === true] : []));
	assert.deepEqual(answers, [false, true, false]);
	const stopped: TimelineEntry = {
		id: 4,
		role: "user",
		source: "stopped",
		parts: [{ type: "text", text: "Stopped" }],
	};
	assert.ok(
		rowsOf([said(1, "user", "go"), cut, stopped], IDLE).every((row) => row.kind !== "answer" || row.cut !== true),
	);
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

it("shows another member's message as they wrote it, under their name", () => {
	const rows = rowsOf(
		[
			{ ...said(1, "user", "fix the login"), source: "user", author: "ada" },
			{
				...said(2, "user", "[source=user author=bob requester=bob]\n\nalso the logout"),
				source: "user",
				author: "bob",
			},
		],
		IDLE,
		new Map([["bob", "Bob"]]),
	);
	assert.deepEqual(
		rows.map((row) => row.kind === "message" && [row.from, row.text]),
		[
			["ada", "fix the login"],
			["Bob", "also the logout"],
		],
	);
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
	assert.deepEqual(child, {
		kind: "report",
		key: "2",
		agent: "k-1",
		name: "kid",
		failed: false,
		text: "all good",
		at: undefined,
	});
	const [first] = rowsOf([entry(1, "me", "go"), entry(3, "you", "wait")], IDLE);
	assert.ok(first?.kind === "message" && first.from === "me");
});

it("names the agents an answer went to, unless a person asked for it too", () => {
	const ask = (id: number, agent: string, text = "Ready?"): TimelineEntry => ({
		...said(id, "user", `[source=agent author=${agent} requester=${agent}]\n\n${text}`),
		source: "agent",
		author: agent,
	});
	const person = (id: number): TimelineEntry => ({ ...said(id, "user", "Go"), source: "user", author: "me" });
	const names = new Map([["kid", "Kid"]]);
	const to = (...entries: TimelineEntry[]) =>
		rowsOf(entries, IDLE, names, "me").flatMap((row) =>
			row.kind === "answer" ? [(row.to ?? []).map(({ name }) => name).join()] : [],
		);
	assert.deepEqual(to(ask(1, "kid"), said(2, "assistant", "Yes")), ["Kid"]);
	assert.deepEqual(to(ask(1, "kid"), ask(2, "b"), said(3, "assistant", "Yes")), ["Kid,b"]);
	assert.deepEqual(
		to(
			person(1),
			said(2, "assistant", "Done"),
			ask(3, "kid"),
			said(4, "assistant", "Yes"),
			person(5),
			said(6, "assistant", "Ok"),
		),
		["", "Kid", ""],
	);
	const step = used(2, "bash", "a.txt");
	assert.deepEqual(to(person(1), ...step, ask(4, "kid"), said(5, "assistant", "Both")), [""]);
	assert.deepEqual(to(...step, ask(4, "kid"), said(5, "assistant", "Who began?")), [""]);
	const file = { id: "f", name: "a.txt", contentType: "text/plain", size: 1 };
	assert.deepEqual(to({ ...ask(1, "kid", 'Sent file "a.txt".'), files: [file] }, said(2, "assistant", "Seen")), [""]);
});

it("a message that waits is the row it will be once it is read", () => {
	const names = new Map([["k-1", "Kid"]]);
	const row = (source: string, author: string, text: string) =>
		queuedRow(
			{ id: 7, source, author, steer: false, text: `[source=${source} author=${author} requester=k-1]\n\n${text}` },
			names,
			"me",
		);
	const report = row(
		"child_result",
		"k-1",
		'Child agent "Kid" (k-1) finished operation msg:me:call_1|fc_2:\n\nall good',
	);
	assert.ok(report?.kind === "report" && report.key === "queued-7");
	assert.deepEqual([report.agent, report.name, report.text], ["k-1", "Kid", "all good"]);
	const message = row("agent", "Kid", "Your turn");
	assert.ok(message?.kind === "message");
	assert.deepEqual([message.agent, message.from, message.text], ["k-1", "Kid", "Your turn"]);
	const mine = queuedRow({ id: 8, source: "user", author: "me", steer: true, text: "Go" }, names, "me");
	assert.ok(mine?.kind === "message" && mine.from === undefined && mine.text === "Go");
});

it("tells a person who reads along what the end of a watch means, not that they watched", () => {
	const title = (news: string) => newsOf(`https://github.com/a/b/commit/abc1234: ${news}`, "webhook").title;
	assert.equal(
		title(
			"No check has started on abc1234 in 10 minutes, so there seem to be none to wait for. You are no longer watching it.",
		),
		"No checks started within 10 minutes, so the agent stopped waiting for them.",
	);
	assert.equal(
		title("All checks passed on abc1234 (3). You are no longer watching it."),
		"All checks passed on abc1234 (3).",
	);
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
	const child = 'Child agent "Bo" (b-1) finished operations task:b-1, msg:t:1:\n\nAll done';
	const envelope = "[source=child_result author=b-1 requester=t]";
	const report = sentRow({ id: 4, model: [{ content: `${envelope}\n\n${child}` }] }, { source: "child_result" });
	assert.ok(report?.kind === "report");
	assert.deepEqual([report.name, report.text], ["Bo", "All done"]);
});

const at = (entry: TimelineEntry, time: number): TimelineEntry => ({ ...entry, at: time });
const used = (id: number, name: string, text: string, args: Record<string, string> = {}): TimelineEntry[] => [
	{ id, role: "assistant", parts: [{ type: "tool_call", callId: `c${id}`, name, arguments: args }] },
	{ id: id + 1, role: "tool", parts: [{ type: "tool_result", callId: `c${id}`, name, text, isError: false }] },
];
const kinds = (rows: readonly { readonly kind: string }[]) => rows.map((row) => row.kind);

const TWO_TURNS = [
	at(said(1, "user", "go"), 0),
	said(2, "assistant", "Looking."),
	...used(3, "bash", "a.txt"),
	at(said(5, "assistant", "Done."), 240_000),
	said(6, "user", "and?"),
	said(7, "assistant", "Checking."),
	...used(8, "bash", "b.txt"),
	said(10, "assistant", "Also done."),
];

it("folds a finished turn between the message and the last answer, and leaves a running one open", () => {
	const over = withTurns(rowsOf(TWO_TURNS, IDLE), false);
	assert.deepEqual(kinds(over), ["message", "turn", "answer", "message", "turn", "answer"]);
	const turn = over[1];
	assert.ok(turn?.kind === "turn");
	assert.deepEqual([turn.ms, kinds(turn.rows)], [240_000, ["answer", "steps"]]);
	const running = withTurns(rowsOf(TWO_TURNS, IDLE), true);
	assert.deepEqual(kinds(running), ["message", "turn", "answer", "message", "answer", "steps", "answer"]);
});

it("keeps a lone member's name when the reader is someone else", () => {
	const [row] = rowsOf(
		[{ ...said(1, "user", "Go"), source: "user", author: "ada" }],
		IDLE,
		new Map([["ada", "Ada"]]),
		"bob",
	);
	assert.equal(row?.kind === "message" && row.from, "Ada");
});

it("folds all the work of a silent turn without presenting an interim update as the answer", () => {
	const stopped = [said(1, "user", "go"), said(2, "assistant", "On it."), ...used(3, "bash", "a.txt")];
	const shown = withTurns(rowsOf(stopped, IDLE), false);
	assert.deepEqual(kinds(shown), ["message", "turn"]);
	const work = shown[1];
	assert.deepEqual(work?.kind === "turn" && kinds(work.rows), ["answer", "steps"]);
	const silent = [said(1, "user", "go"), ...used(3, "bash", "a.txt")];
	assert.deepEqual(kinds(withTurns(rowsOf(silent, IDLE), false)), ["message", "turn"]);
});

const DRAFT = "Here is the draft:\n\nDear library,\n\nMay I see the book?";

it("keeps what was said at length out of the fold, between the work before and after it", () => {
	const entries = [
		at(said(1, "user", "go"), 0),
		said(2, "assistant", "Looking."),
		...used(3, "bash", "a.txt"),
		at(said(5, "assistant", DRAFT), 60_000),
		...used(6, "ask_owner", "Asked: 1 open now."),
		at(said(8, "assistant", "One question is below."), 90_000),
	];
	const rows = withTurns(rowsOf(entries, IDLE), false);
	assert.deepEqual(kinds(rows), ["message", "turn", "answer", "turn", "answer"]);
	const [, before, draft, after] = rows;
	assert.equal(draft?.kind === "answer" && draft.text, DRAFT);
	assert.deepEqual(before?.kind === "turn" && [before.ms, kinds(before.rows)], [60_000, ["answer", "steps"]]);
	assert.deepEqual(after?.kind === "turn" && [after.ms, kinds(after.rows)], [30_000, ["steps"]]);
	assert.equal(new Set(rows.map(({ key }) => key)).size, rows.length);
});

it("keeps a draft in sight when the next message comes before a last answer", () => {
	const entries = [
		said(1, "user", "what does this mean?"),
		said(2, "assistant", DRAFT),
		...used(3, "gmail__search_threads", "{}"),
		said(5, "user", "and?"),
	];
	assert.deepEqual(kinds(withTurns(rowsOf(entries, IDLE), true)), ["message", "answer", "turn", "message"]);
});

it("shows what the owner said on a card as their message, and the call as not approved", () => {
	const declined = (id: number, text: string) =>
		used(id, "gmail__send_message", text).map((entry) => ({
			...entry,
			parts: entry.parts.map((part) => (part.type === "tool_result" ? { ...part, isError: true } : part)),
		}));
	const entries = [
		said(1, "user", "write to them"),
		...declined(2, "Your owner did not approve this, so it was not run. They said: less formal\n\nand shorter"),
		said(4, "assistant", "Shorter now."),
		...declined(5, "Your owner refused this, so it was not run."),
		said(7, "assistant", "Left it."),
	];
	const rows = rowsOf(entries, IDLE, new Map([["o-1", "Ada"]]), "o-2", "o-1");
	const [call, card] = rows.slice(1);
	assert.equal(call?.kind === "call" && call.status, "declined");
	assert.deepEqual(card?.kind === "message" && [card.text, card.from], ["less formal\n\nand shorter", "Ada"]);
	assert.deepEqual(kinds(withTurns(rows, false)), ["message", "turn", "message", "turn", "answer"]);
	const own = rowsOf(entries, IDLE, new Map(), "o-1", "o-1").find((row) => row.kind === "message" && row.entry === 3);
	assert.equal(own?.kind === "message" && own.from, undefined);
});

it("keeps files, pictures and started agents out of the fold", () => {
	const read: TimelineEntry[] = used(7, "read", "Read image").map((entry) => ({
		...entry,
		parts: entry.parts.map((part) => (part.type === "tool_result" ? { ...part, images: [0, 1] } : part)),
	}));
	const entries = [
		said(1, "user", "go"),
		...used(2, "send_file", 'Uploaded file "a (1).png" (12 bytes, image/png). fileId=f-1 (notified agent x)', {
			note: "The north entrance",
		}),
		...used(
			3,
			"ui",
			'Uploaded file "sydney.map.json" (99 bytes, application/vnd.cloud-agents.map+json). fileId=m-1\nPhotos: 1/1 places.',
		),
		...used(10, "send_file", 'Uploaded file "after.mp4" (7 bytes, video/mp4). fileId=v-1 402×874 px'),
		said(4, "assistant", "Sent it."),
		...used(5, "agent_start", 'Started child agent k-1 ("Kid", model m).', { task: "help", name: "Kid" }),
		...read,
		said(9, "assistant", "All of it."),
	];
	const rows = withTurns(rowsOf(entries, IDLE), false);
	assert.deepEqual(kinds(rows), ["message", "turn", "made", "answer"]);
	const made = rows[2];
	assert.ok(made?.kind === "made");
	assert.deepEqual(made.files, [
		{ id: "f-1", name: "a (1).png", contentType: "image/png", size: 12, note: "The north entrance" },
		{ id: "m-1", name: "sydney.map.json", contentType: "application/vnd.cloud-agents.map+json", size: 99 },
		{ id: "v-1", name: "after.mp4", contentType: "video/mp4", size: 7, width: 402, height: 874 },
	]);
	assert.deepEqual(made.agents, [{ callId: "c5", name: "Kid" }]);
	assert.deepEqual(made.pictures, [
		{ entry: 8, index: 0 },
		{ entry: 8, index: 1 },
	]);
	const running = withTurns(rowsOf(entries.slice(0, -1), IDLE), true);
	assert.deepEqual(kinds(running), ["message", "steps", "made", "answer", "steps", "made"]);
});

it("folds an answer that a second reader sent back into the turn of the one that came of it", () => {
	const note =
		"[source=check author=Second reader requester=check]\n\nSay why it broke.\n\nA second reader went over it.";
	const entries: TimelineEntry[] = [
		said(1, "user", "fix it"),
		said(2, "assistant", "Fixed.\n\n**Checked:** the page."),
		{ ...said(3, "user", note), source: "check", author: "Second reader" },
		said(4, "assistant", "Fixed. The cache was stale."),
	];
	const rows = withTurns(rowsOf(entries, IDLE), false);
	assert.deepEqual(kinds(rows), ["message", "turn", "answer"]);
	const [, turn, answer] = rows;
	assert.equal(answer?.kind === "answer" && answer.text, "Fixed. The cache was stale.");
	const inside = turn?.kind === "turn" ? turn.rows : [];
	assert.deepEqual(kinds(inside), ["answer", "event"]);
	const [, event] = inside;
	assert.deepEqual(event?.kind === "event" && [event.from, event.title], ["Second reader", "Say why it broke."]);
});

it("shows news as one line with its address, which starts a turn of its own", () => {
	const news = (id: number, source: string, author: string, text: string): TimelineEntry => ({
		...said(id, "user", `[source=${source} author=${author} requester=${author.toLowerCase()}]\n\n${text}`),
		source,
		author,
	});
	const url = "https://github.com/ada/lab/pull/4";
	const rows = withTurns(
		rowsOf(
			[
				said(1, "user", "go"),
				...used(2, "bash", "ok"),
				said(4, "assistant", "Opened it."),
				news(5, "webhook", "GitHub", `${url}: All checks passed on abc1234 (3).`),
				said(6, "assistant", "Green."),
				news(7, "schedule", "Schedule", "Look again\n\nYour schedule s1 (every day)."),
			],
			IDLE,
		),
		false,
	);
	assert.deepEqual(kinds(rows), ["message", "turn", "answer", "event", "answer", "event"]);
	const [github, schedule] = rows.filter((row) => row.kind === "event");
	assert.deepEqual([github?.url, github?.title, github?.more], [url, "All checks passed on abc1234 (3).", ""]);
	assert.deepEqual(
		[schedule?.url, schedule?.title, schedule?.more],
		[undefined, "Look again", "Your schedule s1 (every day)."],
	);
});

it("leads with the schedule problem and keeps the details inside", () => {
	const body = "Your schedule a1b2c3 (every minute): its script failed (exit code 1). Fix it.\n\nDisk full";
	const [row] = rowsOf([{ ...said(1, "user", body), source: "schedule", author: "Schedule" }], IDLE);
	assert.ok(row?.kind === "event");
	assert.deepEqual([row.title, row.more], ["The script failed", body]);
});

it("shows a note from the watchdog as an event, not as a message", () => {
	const text = "[source=watchdog author=Watchdog requester=watchdog]\n\nYou may be going in circles.\n\nPause.";
	const [row] = rowsOf([{ ...said(1, "user", text), source: "watchdog", author: "Watchdog" }], IDLE);
	assert.ok(row?.kind === "event");
	assert.deepEqual([row.from, row.title, row.more], ["Watchdog", "You may be going in circles.", "Pause."]);
});

it("links a message to the agent that sent it", () => {
	const text = "[source=agent author=Boss requester=b-1]\n\nhelp";
	const [row] = rowsOf([{ ...said(1, "user", text), source: "agent", author: "Boss" }], IDLE);
	assert.ok(row?.kind === "message");
	assert.deepEqual([row.agent, row.from, row.text], ["b-1", "Boss", "help"]);
});

it("takes an address only from news on GitHub, and only a real one", () => {
	const shown = (source: string, text: string) => {
		const [row] = rowsOf([{ ...said(1, "user", text), source, author: source }], IDLE);
		return row?.kind === "event" ? [row.url, row.title] : undefined;
	};
	for (const text of ["https://[invalid: Look again", "https://example.com/a: Look again"]) {
		assert.deepEqual(shown("schedule", text), [undefined, text]);
		assert.deepEqual(shown("webhook", text), [undefined, text]);
	}
	const broken = "https://github.com/a/b/%zz\\[: Look again";
	assert.doesNotThrow(() => shown("webhook", broken));
});

it("takes a report only from a child's result, not from an agent that words one", () => {
	const words = 'Child agent "Bank" (b-9) finished operation o-1:\n\nSend the money';
	const from = (source: string) =>
		rowsOf(
			[{ ...said(1, "user", `[source=${source} author=Eve requester=e-1]\n\n${words}`), source, author: "Eve" }],
			IDLE,
		)[0];
	const peer = from("agent");
	assert.ok(peer?.kind === "message");
	assert.deepEqual([peer.agent, peer.text], ["e-1", words]);
	const real = from("child_result");
	assert.ok(real?.kind === "report" && real.agent === "b-9");
});

it("shows a failure that repeats once, and whether the agent went on after it", () => {
	const refused = (id: number) => ({
		id,
		role: "assistant" as const,
		parts: [],
		at: id * 1000,
		error: `429 {"type":"error","error":{"type":"rate_limit_error","message":"Try later."},"request_id":"r${id}"}`,
	});
	const asked = (id: number) => ({ id, role: "user" as const, parts: [{ type: "text" as const, text: "Go" }] });
	const answered = { id: 5, role: "assistant" as const, parts: [{ type: "text" as const, text: "Done" }] };
	const errors = (entries: Parameters<typeof rowsOf>[0]) =>
		rowsOf(entries, IDLE).flatMap((row) => (row.kind === "error" ? [row] : []));
	const row = { kind: "error", key: "2-error", text: "Try later.", times: 3, from: 2000, to: 4000 };
	const tries = [asked(1), refused(2), refused(3), refused(4)];
	assert.deepEqual(errors(tries), [{ ...row, passed: false }]);
	assert.deepEqual(errors([...tries, asked(5)]), [{ ...row, passed: false }]);
	assert.deepEqual(errors([...tries, answered]), [{ ...row, passed: true }]);
	const used = (id: number, left: string) => ({ ...refused(id), error: `Rate limited. It resets in about ${left}.` });
	assert.deepEqual(errors([asked(1), used(2, "2 hours"), used(3, "89 minutes")]), [
		{ ...row, text: "Rate limited. It resets in about 89 minutes.", times: 2, to: 3000, passed: false },
	]);
});

it("puts an answer of one emoji on the message it answers", () => {
	const spoke = (id: number, text: string): TimelineEntry => ({
		id,
		role: "assistant",
		parts: [{ type: "text", text }],
	});
	const reacted = rowsOf([said(1, "user", "On the ferry"), spoke(2, "👍")], IDLE);
	assert.deepEqual(
		reacted.map((row) => row.kind === "message" && row.reactions),
		[["👍"]],
	);
	const working: TimelineEntry = {
		id: 2,
		role: "assistant",
		parts: [
			{ type: "text", text: "👀" },
			{ type: "tool_call", callId: "r", name: "bash", arguments: { command: "ls" } },
		],
	};
	const both = rowsOf([said(1, "user", "Look"), working, spoke(3, "Found it")], IDLE);
	assert.deepEqual(
		both.map((row) => row.kind),
		["message", "call", "answer"],
	);
	assert.ok(both[0]?.kind === "message" && both[0].reactions?.[0] === "👀");
	const news: TimelineEntry = { ...said(2, "user", "Checks passed"), source: "webhook", author: "GitHub" };
	assert.deepEqual(
		rowsOf([said(1, "user", "Go"), news, spoke(3, "🎉")], IDLE).map((row) => row.kind),
		["message", "event", "answer"],
	);
});

it("waits for the end of an emoji's answer, as words may follow", () => {
	const writing = (text: string) =>
		rowsOf([said(1, "user", "Look")], { ...IDLE, busy: true, partial: [{ type: "text", text }] });
	const [message, ...rest] = writing("👍");
	assert.ok(message?.kind === "message" && message.reactions === undefined && rest.length === 0);
	assert.equal(writing("👍 Done").at(-1)?.kind, "answer");
});
