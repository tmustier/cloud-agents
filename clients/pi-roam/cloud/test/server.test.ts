import assert from "node:assert/strict";
import { afterEach, beforeEach, it } from "node:test";
import { fileURLToPath } from "node:url";
import { BACKGROUND_CONTEXT as context, type SessionId, sessionOf, until, Workspace } from "@earendil-works/pi-roam/v1";
import { Things } from "@earendil-works/pi-roam/v1/server";
import { builtInPlugin, type KindServer, kindServer, pluginFacet, within } from "@earendil-works/pi-roam/v1/testing";
import { ArchiveSync } from "../cloud-archive.ts";
import { SessionPlacement } from "../cloud-sessions.ts";
import type { TokenVault } from "../connection.ts";
import { ConnectionKind } from "../contract.ts";
import { PlacementStore } from "../placements.ts";
import { cloudPlugin } from "../plugin.ts";
import { connectionServer } from "../server.ts";
import { SessionList } from "../session-list.ts";
import { relay } from "../socket-relay.ts";
import { relayEnds } from "./relay-ends.ts";

const ROOT = fileURLToPath(new URL("../", import.meta.url));

const worker = {
	failing: false,
	changes: undefined as ((cursor: string | null) => unknown) | undefined,
	busy: false,
	calls: [] as string[],
	agents: [] as Record<string, unknown>[],
	approvals: [] as Record<string, unknown>[],
};
const agent = (id: string, createdAt: number) => ({
	id,
	name: id,
	task: `task ${id}`,
	model: "m",
	status: "idle",
	pendingApprovals: 0,
	usageCost: 0,
	createdAt,
	updatedAt: createdAt,
});
const fakeFetch = async (input: string, init?: RequestInit) => {
	const auth = new Headers(init?.headers).get("authorization") ?? "";
	const method = init?.method ?? "GET";
	const path = new URL(input).pathname;
	const body = typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
	worker.calls.push(`${method} ${path}${body ? ` ${JSON.stringify(body)}` : ""}`);
	if (worker.failing) return new Response("boom", { status: 500, statusText: "Internal Server Error" });
	if (auth !== "Bearer secret-token") return Response.json({ error: "unauthorised" }, { status: 401 });
	if (method === "GET" && path === "/agents" && worker.changes) {
		const query = new URL(input).searchParams;
		assert.equal(query.get("changes"), "1");
		return Response.json(worker.changes(query.get("since")));
	}
	if (method === "GET" && path === "/agents") return Response.json(worker.agents);
	if (method === "GET" && path === "/approvals") return Response.json(worker.approvals);
	if (method === "GET" && /^\/agents\/[^/]+\/wait\/[^/]+$/.test(path)) {
		return worker.busy
			? Response.json({ status: "running" }, { status: 202 })
			: Response.json({ status: "done", text: "Done." });
	}
	if (method === "POST" && /^\/agents\/[^/]+\/messages$/.test(path)) {
		return Response.json({ operationId: "op1", accepted: true });
	}
	const one = /^\/agents\/([^/]+)(?:\/(\w+))?$/.exec(path);
	if (one && method === "POST" && one[2] === "stop") worker.busy = false;
	if (one && method === "POST" && one[2] === "archive" && worker.busy) {
		return Response.json({ error: "still running" }, { status: 409 });
	}
	if (one && method === "POST") return Response.json({ ok: true });
	const decide = /^\/approvals\/(\w+)$/.exec(path);
	if (decide && method === "POST") {
		worker.approvals = worker.approvals.filter((a) => a.key !== decide[1]);
		return Response.json({ ok: true });
	}
	return Response.json({ error: "not found" }, { status: 404 });
};

const kept = new Map<string, Uint8Array>();
const memoryVault: TokenVault = {
	put: async (_thing, value) => {
		const token = `t${kept.size}`;
		kept.set(token, value.slice());
		return token;
	},
	replace: async (_thing, token, value) => kept.set(token, value.slice()),
	use: async (_thing, token, fn) => fn(kept.get(token)?.slice() ?? new Uint8Array()),
};

let k: KindServer<typeof ConnectionKind>;
beforeEach(async () => {
	worker.failing = false;
	worker.changes = undefined;
	worker.calls = [];
	worker.agents = [agent("a1", 1), agent("a2", 2)];
	worker.approvals = [
		{ key: "k1", agentId: "a2", taskId: "7", tool: "slack__send", arguments: { text: "hi" }, createdAt: 5, until: 9 },
		{
			key: "k0",
			agentId: "a1",
			taskId: "3",
			tool: "old",
			arguments: {},
			createdAt: 1,
			until: 2,
			decision: { allow: true },
		},
	];
	k = await kindServer(
		{ name: cloudPlugin.name, root: ROOT, server: connectionServer(fakeFetch, memoryVault) },
		ConnectionKind,
		context,
		[await pluginFacet(builtInPlugin("providers"), "server", context)],
	);
});
afterEach(() => k.close());

async function as(role: "viewer" | "participant" | "admin") {
	const ann = await k.person("Ann");
	const connection = await k.thingIn(k.pi);
	await k.role(k.pi, connection, { kind: "person", person: ann.person }, role);
	if (role !== "admin") {
		const bob = await k.person("Bob");
		await k.role(k.pi, connection, { kind: "person", person: bob.person }, "admin");
		await k.holding(bob, k.pi, connection, (ref, ctx) =>
			ref.configure!({ url: "https://worker.example", token: "secret-token" }, ctx),
		);
	}
	return { ann, connection };
}

it("lists the Worker's agents, newest first, and the approvals still waiting, once an Admin configures it", async () => {
	const { ann, connection } = await as("admin");
	await k.holding(ann, k.pi, connection, async (ref, ctx) => {
		await ref.configure!({ url: "https://worker.example/", token: "secret-token" }, ctx);
		await until(ref.agents!, (agents) => agents.length === 2, within("the agents", ctx));
		assert.deepEqual(
			ref.agents!.value.map((a: { id: string }) => a.id),
			["a2", "a1"],
		);
		assert.deepEqual(
			ref.approvals!.value.map((a: { key: string }) => a.key),
			["k1"],
		);
		assert.equal(ref.url!.value, "https://worker.example");
		assert.equal(ref.hasToken!.value, true);
		assert.equal(ref.error!.value, "");
	});
});

it("polls with the last accepted cursor, keeps approvals across an empty delta, and accepts a restart", async () => {
	const seen: Array<string | null> = [];
	worker.changes = (cursor) => {
		seen.push(cursor);
		if (cursor === null) return { agents: worker.agents, approvals: worker.approvals, cursor: "one/1" };
		if (seen.length === 2) return { agents: [], delta: true, cursor };
		if (cursor === "one/1")
			return { agents: [{ ...agent("a1", 1), status: "running" }], delta: true, cursor: "two/1" };
		return { agents: [agent("new", 3)], approvals: [], cursor: "fresh/1" };
	};
	const { ann, connection } = await as("admin");
	await k.holding(ann, k.pi, connection, async (ref, ctx) => {
		await ref.configure!({ url: "https://worker.example/", token: "secret-token" }, ctx);
		await until(ref.approvals!, (rows) => rows.length === 1, within("the first approval", ctx));
		await ref.refresh!(ctx);
		const changed = await ref.list!({}, ctx);
		assert.deepEqual(
			changed.agents.map((row) => row.status),
			["idle", "running"],
		);
		assert.equal(ref.approvals!.value.length, 1);
		const reset = await ref.list!({}, ctx);
		assert.deepEqual(
			reset.agents.map((row) => row.id),
			["new"],
		);
		await until(ref.approvals!, (rows) => rows.length === 0, within("the reset", ctx));
		assert.deepEqual(seen, [null, "one/1", "one/1", "two/1"]);
		assert.equal(worker.calls.includes("GET /approvals"), false);
	});
});

it("keeps the saved draft and applies the call's explicit overrides for Pi's approval", async () => {
	worker.approvals = [
		{
			key: "k1",
			agentId: "a2",
			taskId: "7",
			tool: "gmail__send_draft",
			arguments: { draftId: "435a", to: "new@example.org" },
			draft: { to: "old@example.org", subject: "Tomorrow", body: "Hello", attachments: ["report.pdf"] },
			createdAt: 5,
			until: 9,
		},
	];
	const { ann, connection } = await as("participant");
	await k.holding(ann, k.pi, connection, async (ref, ctx) => {
		await until(ref.approvals!, (rows) => rows.length === 1, within("the saved draft", ctx));
		const [row] = ref.approvals!.value;
		assert.ok(row);
		assert.deepEqual(JSON.parse(row.arguments), {
			draftId: "435a",
			to: "new@example.org",
			subject: "Tomorrow",
			body: "Hello",
			attachments: ["report.pdf"],
		});
	});
});

it("lets a Participant decide and end what an agent waits for, each followed by a refresh", async () => {
	const { ann, connection } = await as("participant");
	await k.holding(ann, k.pi, connection, async (ref, ctx) => {
		assert.equal(ref.configure, undefined);
		worker.calls = [];
		await ref.unwatch!({ agent: "a1", url: "https://github.com/o/r/pull/6" }, ctx);
		await ref.unschedule!({ agent: "a1", id: "s1" }, ctx);
		await ref.decide!({ key: "k1", agentId: "a2", taskId: "7", allow: false, reason: "no" }, ctx);
		await until(ref.approvals!, (approvals) => approvals.length === 0, within("the decided approval", ctx));
		const writes = worker.calls.filter((c) => c.startsWith("POST"));
		assert.deepEqual(writes, [
			'POST /agents/a1/watches {"stop":"https://github.com/o/r/pull/6"}',
			'POST /agents/a1/schedules {"stop":"s1"}',
			'POST /approvals/k1 {"agentId":"a2","taskId":"7","allow":false,"reason":"no"}',
		]);
	});
	assert.ok(worker.calls.filter((c) => c === "GET /agents").length >= 3, "a refresh after each change");
});

it("says what each agent needs from its owner, in the list kept and in one asked for now", async () => {
	const { ann, connection } = await as("viewer");
	const asks = { needsYou: "question", replies: ["Yes", "No"], unread: true, saidThrough: 11, repo: "ann/site" };
	const shared = { ...agent("a2", 2), owner: "bob", access: "view" };
	worker.agents = [{ ...agent("a1", 1), ...asks, pinned: true, needsYou: "question" }, shared];
	await k.holding(ann, k.pi, connection, async (ref, ctx) => {
		const { agents } = await ref.list!({}, ctx);
		assert.deepEqual(agents[1], { ...agent("a1", 1), ...asks, pinned: true });
		assert.deepEqual(agents[0], shared);
		await until(ref.agents!, (kept) => kept[1]?.needsYou === "question", within("the list kept", ctx));
		worker.failing = true;
		await assert.rejects(ref.list!({}, ctx), /500/);
	});
});

it("lets a Participant message an agent, wait for its answer, mark it seen and stop it", async () => {
	const { ann, connection } = await as("participant");
	await k.holding(ann, k.pi, connection, async (ref, ctx) => {
		worker.calls = [];
		worker.busy = true;
		const { operation } = await ref.send!({ agent: "a1", text: "Yes", steer: true }, ctx);
		assert.deepEqual(await ref.wait!({ agent: "a1", operation }, ctx), { status: "running" });
		await ref.abort!({ agent: "a1" }, ctx);
		worker.busy = false;
		assert.deepEqual(await ref.wait!({ agent: "a1", operation }, ctx), { status: "done", text: "Done." });
		await ref.seen!({ agent: "a1", through: 11 }, ctx);
		await ref.stop!({ agent: "a1", tree: true }, ctx);
		assert.deepEqual(
			worker.calls.filter((call) => !call.startsWith("GET /a")),
			[
				'POST /agents/a1/messages {"text":"Yes","steer":true}',
				"POST /agents/a1/abort",
				'POST /agents/a1/seen {"through":11}',
				'POST /agents/a1/stop {"tree":true}',
			],
		);
		assert.equal(worker.calls.filter((call) => call.startsWith("GET /agents/a1/wait/op1")).length, 2);
	});
});

it("lets a Viewer read and refresh, not run agents or configure", async () => {
	const { ann, connection } = await as("viewer");
	await k.holding(ann, k.pi, connection, async (ref, ctx) => {
		assert.equal(ref.configure, undefined);
		assert.equal(ref.decide, undefined);
		assert.equal(ref.start, undefined);
		assert.equal(ref.send, undefined);
		assert.equal(ref.stop, undefined);
		await ref.refresh!(ctx);
		await until(ref.agents!, (agents) => agents.length === 2, within("the agents", ctx));
	});
});

it("shows a failing Worker's answer and keeps the last list", async () => {
	const { ann, connection } = await as("admin");
	await k.holding(ann, k.pi, connection, async (ref, ctx) => {
		await ref.configure!({ url: "https://worker.example", token: "secret-token" }, ctx);
		await until(ref.agents!, (agents) => agents.length === 2, within("the agents", ctx));
		worker.failing = true;
		await ref.refresh!(ctx);
		await until(ref.error!, (error) => error.includes("500"), within("the error", ctx));
		assert.equal(ref.agents!.value.length, 2);
	});
});

it("says it isn't connected before it is", async () => {
	const ann = await k.person("Ann");
	const connection = await k.thingIn(k.pi);
	await k.role(k.pi, connection, { kind: "person", person: ann.person }, "admin");
	await k.holding(ann, k.pi, connection, async (ref, ctx) => {
		await ref.refresh!(ctx);
		await until(ref.error!, (error) => error.startsWith("Not connected"), within("the error", ctx));
		await assert.rejects(ref.decide!({ key: "k1", agentId: "a2", taskId: "7", allow: true }, ctx), /Not connected/);
	});
});

it("archives and restores a cloud session's agent with the session, undoing Archive for one at work", async () => {
	const { connection } = await as("viewer");
	const workspace = await k.workspace("01a29e82-ee51-77d1-a846-da127078d74d" as SessionId);
	const session = sessionOf(workspace);
	await k.role(workspace, workspace, { kind: "agent", session }, "editor");
	const posts = () => worker.calls.filter((call) => call.startsWith("POST"));
	const path = `POST /agents/${session}`;
	await k.host.root(async (ctx) => {
		const store = await ctx.get(PlacementStore, {});
		await store.set({ session, placement: { at: "cloud", connection, agent: "", archived: false } }, ctx);
		assert.deepEqual(await store.cloud({}, ctx), [session]);
		await ctx.get(ArchiveSync, { session });
		const kept = await ctx.get(SessionPlacement, { session });
		const settled = (archived: boolean) =>
			until(kept.placement, (placement) => placement.archived === archived, within("the agent to follow", ctx));
		worker.busy = true;
		await k.things.setArchived({ parent: k.pi, workspace, archived: true }, ctx);
		const things = await ctx.get(Things, {});
		const deadline = within("the session to come back", ctx);
		while ((await things.archivedOf({ workspaces: [workspace] }, deadline))[0]?.archived)
			await new Promise((resolve) => setImmediate(resolve));
		assert.deepEqual(posts(), [`${path}/archive`]);
		assert.equal(worker.busy, true);
		worker.busy = false;
		await k.things.setArchived({ parent: k.pi, workspace, archived: true }, ctx);
		await settled(true);
		assert.deepEqual(posts(), [`${path}/archive`, `${path}/archive`]);
		worker.calls = [];
		await k.things.setArchived({ parent: k.pi, workspace, archived: false }, ctx);
		await settled(false);
		assert.deepEqual(posts(), [`${path}/restore`]);
	}, context);
});

it("archives and restores a session whose agent was archived or restored elsewhere, telling the agent nothing", async () => {
	const { connection } = await as("admin");
	const workspace = await k.workspace("01a29e82-ee51-77d1-a846-da127078d74d" as SessionId);
	const session = sessionOf(workspace);
	await k.role(workspace, workspace, { kind: "agent", session }, "editor");
	const ann = await k.person("Ann");
	await k.role(k.pi, connection, { kind: "person", person: ann.person }, "admin");
	await k.holding(ann, k.pi, connection, (ref, ctx) =>
		ref.configure!({ url: "https://worker.example", token: "secret-token" }, ctx),
	);
	await k.host.root(async (ctx) => {
		const store = await ctx.get(PlacementStore, {});
		await store.set({ session, placement: { at: "cloud", connection, agent: "a1", archived: false } }, ctx);
		await ctx.get(ArchiveSync, { session });
		const list = await ctx.get(SessionList, { connection });
		const things = await ctx.get(Things, {});
		const archived = async () => (await things.archivedOf({ workspaces: [workspace] }, ctx))[0]?.archived;
		worker.calls = [];
		worker.agents = [{ ...agent("a1", 1), archivedAt: 5 }];
		await list.look(ctx);
		assert.equal(await archived(), true);
		worker.agents = [agent("a1", 1)];
		await list.look(ctx);
		assert.equal(await archived(), false);
		await k.things.setArchived({ parent: k.pi, workspace, archived: true }, ctx);
		await list.look(ctx);
		assert.equal(await archived(), true);
		const posts = () =>
			worker.calls.filter((call) => call.startsWith("POST")).filter((call) => !call.endsWith("/a1/archive"));
		assert.deepEqual(posts(), []);
		assert.deepEqual(await list.restore({ agent: "a1" }, ctx), { session });
		assert.equal(await archived(), false);
		assert.deepEqual(posts(), ["POST /agents/a1/restore"]);
	}, context);
});

it("gives a session its agent's later name, and leaves a name a person gave in Pi", async () => {
	const { connection } = await as("admin");
	const workspace = await k.workspace("01a29e82-ee51-77d1-a846-da127078d74d" as SessionId);
	const session = sessionOf(workspace);
	const ann = await k.person("Ann");
	await k.role(k.pi, connection, { kind: "person", person: ann.person }, "admin");
	await k.holding(ann, k.pi, connection, (ref, ctx) =>
		ref.configure!({ url: "https://worker.example", token: "secret-token" }, ctx),
	);
	await k.host.root(async (ctx) => {
		const store = await ctx.get(PlacementStore, {});
		await store.set({ session, placement: { at: "cloud", connection, agent: "a1", archived: false } }, ctx);
	}, context);
	// Each look holds the list anew, as the minute's look does: what it remembers has to outlive the hold.
	const lookAt = (name: string) =>
		k.host.root(async (ctx) => {
			worker.agents = [{ ...agent("a1", 1), name }];
			await (await ctx.get(SessionList, { connection })).look(ctx);
		}, context);
	const rename = (name: string) =>
		k.host.root(
			async (ctx) => void (await (await ctx.get(Workspace, { workspace })).setName!({ name }, ctx)),
			context,
		);
	const name = () =>
		k.host.root(async (ctx) => {
			const own = await ctx.get(Workspace, { workspace });
			return (await until(own.info, (info) => info !== undefined, within("the session's name", ctx))).name;
		}, context);
	await rename("Fix the rain rule so that");
	await lookAt("Fix the rain rule so that");
	await lookAt("Rain rule fixed");
	assert.equal(await name(), "Rain rule fixed");
	await rename("Mine");
	await lookAt("Rain rule, again");
	await lookAt("Rain rule, a third time");
	assert.equal(await name(), "Mine");
});

it("answers the sessions of the agents at work, for Pi to keep connected, and no others", async () => {
	const { connection } = await as("admin");
	const ann = await k.person("Ann");
	await k.role(k.pi, connection, { kind: "person", person: ann.person }, "admin");
	await k.holding(ann, k.pi, connection, (ref, ctx) =>
		ref.configure!({ url: "https://worker.example", token: "secret-token" }, ctx),
	);
	const sessions = [
		"01a29e82-ee51-77d1-a846-da127078d74d",
		"01a29e82-ee51-77d1-a846-da127078d74e",
		"01a29e82-ee51-77d1-a846-da127078d74f",
	] as SessionId[];
	const [one, two] = sessions;
	await k.host.root(async (ctx) => {
		const store = await ctx.get(PlacementStore, {});
		for (const [at, session] of sessions.entries()) {
			const agent = `a${at + 1}`;
			await store.set({ session, placement: { at: "cloud", connection, agent, archived: false } }, ctx);
		}
		const list = await ctx.get(SessionList, { connection });
		worker.agents = [agent("a1", 1), agent("a2", 2), agent("a3", 3)];
		assert.deepEqual(await list.look(ctx), { working: [] });
		worker.agents = [
			{ ...agent("a1", 1), status: "running" },
			{ ...agent("a2", 2), status: "waiting_approval", pendingApprovals: 1 },
			{ ...agent("a3", 3), status: "running", archivedAt: 4 },
		];
		const { working } = await list.look(ctx);
		assert.deepEqual(working.toSorted(), [one, two]);
		worker.agents = [agent("a1", 1), agent("a2", 2), agent("a3", 3)];
		assert.deepEqual(await list.look(ctx), { working: [] });
	}, context);
});

it("relays a desktop, and drops a viewer that falls too far behind", async () => {
	const { ann, connection } = await as("participant");
	const { page, upstream, asked, connect } = relayEnds();
	const request = {
		params: { workspace: k.pi, connection, agent: "a1", channel: "stream" },
	};
	await k.host.root(
		async (ctx) => {
			await relay(page, request, ctx, connect);
			assert.deepEqual(asked, ["wss://worker.example/agents/a1/desktop/stream?resume=1 secret-token"]);
			upstream.dispatchEvent(new MessageEvent("message", { data: "frame" }));
			assert.deepEqual(page.sent, ["frame"]);
			page.bufferedAmount = 5 * 1024 * 1024;
			upstream.dispatchEvent(new MessageEvent("message", { data: "frame" }));
			assert.equal(page.closed, 1013);
			assert.deepEqual(page.sent, ["frame"]);
		},
		context,
		{ principal: ann },
	);
});

it("knows the agent of a session that runs in the cloud", async () => {
	const { ann, connection } = await as("participant");
	const own = sessionOf(await k.workspace("01a29e82-ee51-77d1-a846-da127078d700" as SessionId));
	const shown = sessionOf(await k.workspace("01a29e82-ee51-77d1-a846-da127078d710" as SessionId));
	const local = sessionOf(await k.workspace("01a29e82-ee51-77d1-a846-da127078d720" as SessionId));
	await k.host.root(async (ctx) => {
		const store = await ctx.get(PlacementStore, {});
		await store.set({ session: own, placement: { at: "cloud", connection, agent: "", archived: false } }, ctx);
		await store.set({ session: shown, placement: { at: "cloud", connection, agent: "a1", archived: false } }, ctx);
		await store.set({ session: local, placement: { at: "here", connection: "", agent: "", archived: false } }, ctx);
	}, context);
	await k.holding(ann, k.pi, connection, async (ref, ctx) => {
		assert.deepEqual(await ref.agentOf!({ session: own }, ctx), { agent: own });
		assert.deepEqual(await ref.agentOf!({ session: shown }, ctx), { agent: "a1" });
		assert.deepEqual(await ref.agentOf!({ session: local }, ctx), { agent: null });
	});
});

it("opens no desktop for someone who may only read", async () => {
	const { ann, connection } = await as("viewer");
	const { page, asked, connect } = relayEnds();
	const request = { params: { workspace: k.pi, connection, agent: "a1", channel: "stream" } };
	await k.host.root((ctx) => relay(page, request, ctx, connect), context, { principal: ann });
	assert.equal(page.closed, 4403);
	assert.deepEqual(asked, []);
	await k.holding(ann, k.pi, connection, async (ref) => assert.equal(ref.desktop, undefined));
});

it("closes the viewer socket if upstream connect() throws synchronously", async () => {
	const { ann, connection } = await as("participant");
	const { page } = relayEnds();
	const request = { params: { workspace: k.pi, connection, agent: "a1", channel: "stream" } };
	await k.host.root(
		(ctx) =>
			relay(page, request, ctx, () => {
				throw new Error("bad url");
			}),
		context,
		{ principal: ann },
	);
	assert.equal(page.closed, 1012);
});

it("bounds early viewer frames buffered before upstream opens", async () => {
	const { ann, connection } = await as("participant");
	const { page, upstream, connect } = relayEnds();
	const request = { params: { workspace: k.pi, connection, agent: "a1", channel: "control" } };
	await k.host.root(
		async (ctx) => {
			await relay(page, request, ctx, connect);
			// Send > 1 MiB of early frames before upstream opens; viewer must be dropped with 1013.
			const chunk = Buffer.alloc(600 * 1024, 1);
			page.emit("message", chunk, true);
			assert.equal(page.closed, undefined);
			page.emit("message", chunk, true);
			assert.equal(page.closed, 1013);
			assert.equal(upstream.closed, true);
		},
		context,
		{ principal: ann },
	);
});
