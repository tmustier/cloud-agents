import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { afterEach, beforeEach, it } from "node:test";
import { fileURLToPath } from "node:url";
import { BACKGROUND_CONTEXT as context, type SessionId, sessionOf, until } from "@earendil-works/pi-roam/v1";
import { Things } from "@earendil-works/pi-roam/v1/server";
import { type KindServer, kindServer, within } from "@earendil-works/pi-roam/v1/testing";
import { ArchiveSync } from "../cloud-archive.ts";
import { SessionPlacement } from "../cloud-sessions.ts";
import type { TokenVault } from "../connection.ts";
import { AgentFeed, ConnectionKind } from "../contract.ts";
import { PlacementStore } from "../placements.ts";
import { cloudPlugin } from "../plugin.ts";
import { connectionServer } from "../server.ts";
import { SessionList } from "../session-list.ts";
import { relay } from "../socket-relay.ts";
import { IDLE, type TimelineEvent } from "../timeline.ts";

const ROOT = fileURLToPath(new URL("../", import.meta.url));

const worker = {
	failing: false,
	busy: false,
	calls: [] as string[],
	agents: [] as Record<string, unknown>[],
	approvals: [] as Record<string, unknown>[],
	changes: {} as Record<string, unknown>,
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
const streams: { send(event: TimelineEvent): void; end(): void; closed: boolean }[] = [];
function openStream(signal: AbortSignal | undefined): Response {
	const encoder = new TextEncoder();
	return new Response(
		new ReadableStream<Uint8Array>({
			start(controller) {
				const stream = {
					send: (event: TimelineEvent) => controller.enqueue(encoder.encode(`data: ${JSON.stringify(event)}\n\n`)),
					end: () => controller.close(),
					closed: false,
				};
				signal?.addEventListener("abort", () => {
					stream.closed = true;
					controller.error(signal.reason);
				});
				streams.push(stream);
				stream.send({
					type: "snapshot",
					entries: [{ id: 2, role: "user", parts: [{ type: "text", text: "hi" }] }],
					live: { ...IDLE, busy: true, partial: [{ type: "text", text: "hel" }] },
					earlier: 1,
				});
			},
		}),
	);
}
const fakeFetch = async (input: string, init?: RequestInit) => {
	const auth = new Headers(init?.headers).get("authorization") ?? "";
	const method = init?.method ?? "GET";
	const path = new URL(input).pathname;
	const body = typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
	worker.calls.push(`${method} ${path}${body ? ` ${JSON.stringify(body)}` : ""}`);
	if (worker.failing) return new Response("boom", { status: 500, statusText: "Internal Server Error" });
	if (auth !== "Bearer secret-token") return Response.json({ error: "unauthorised" }, { status: 401 });
	if (method === "GET" && path === "/agents") return Response.json(worker.agents);
	if (method === "GET" && path === "/approvals") return Response.json(worker.approvals);
	if (method === "POST" && path === "/agents") {
		const made = { ...agent(`new-${worker.agents.length}`, 100), task: body.task, name: body.name ?? body.task };
		worker.agents.push(made);
		return Response.json(made, { status: 201 });
	}
	const one = /^\/agents\/([^/]+)(?:\/(\w+))?$/.exec(path);
	if (one && method === "GET" && one[2] === "stream") return openStream(init?.signal ?? undefined);
	if (one && method === "GET" && one[2] === "changes") return Response.json(worker.changes);
	if (one && method === "GET" && one[2] === "entries") {
		return Response.json({ entries: [{ id: 1, role: "user", parts: [{ type: "text", text: "earlier" }] }] });
	}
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
	worker.calls = [];
	streams.length = 0;
	worker.agents = [agent("a1", 1), agent("a2", 2)];
	worker.approvals = [
		{ key: "k1", agentId: "a2", tool: "slack__send", arguments: { text: "hi" }, createdAt: 5, until: 9 },
		{ key: "k0", agentId: "a1", tool: "old", arguments: {}, createdAt: 1, until: 2, decision: { allow: true } },
	];
	k = await kindServer(
		{ name: cloudPlugin.name, root: ROOT, server: connectionServer(fakeFetch, memoryVault) },
		ConnectionKind,
		context,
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

it("lets a Participant start, prompt, steer, stop and decide, each followed by a refresh", async () => {
	const { ann, connection } = await as("participant");
	await k.holding(ann, k.pi, connection, async (ref, ctx) => {
		assert.equal(ref.configure, undefined);
		const id = await ref.start!({ task: "count files", model: "anthropic/x" }, ctx);
		assert.equal(id, "new-2");
		await until(ref.agents!, (agents) => agents.length === 3, within("the new agent", ctx));
		worker.calls = [];
		await ref.send!({ agent: id, text: "and folders", steer: false }, ctx);
		await ref.send!({ agent: id, text: "faster", steer: true }, ctx);
		await ref.abort!({ agent: id }, ctx);
		await ref.stop!({ agent: id, tree: true }, ctx);
		await ref.unwatch!({ agent: id, url: "https://github.com/o/r/pull/6" }, ctx);
		await ref.unschedule!({ agent: id, id: "s1" }, ctx);
		await ref.archive!({ agent: id }, ctx);
		await ref.restore!({ agent: id }, ctx);
		await ref.decide!({ key: "k1", allow: false, reason: "no" }, ctx);
		await until(ref.approvals!, (approvals) => approvals.length === 0, within("the decided approval", ctx));
		const writes = worker.calls.filter((c) => c.startsWith("POST"));
		assert.deepEqual(writes, [
			'POST /agents/new-2/messages {"text":"and folders","steer":false}',
			'POST /agents/new-2/messages {"text":"faster","steer":true}',
			"POST /agents/new-2/abort {}",
			'POST /agents/new-2/stop {"tree":true}',
			'POST /agents/new-2/watches {"stop":"https://github.com/o/r/pull/6"}',
			'POST /agents/new-2/schedules {"stop":"s1"}',
			"POST /agents/new-2/archive",
			"POST /agents/new-2/restore",
			'POST /approvals/k1 {"allow":false,"reason":"no"}',
		]);
	});
	assert.ok(worker.calls.filter((c) => c === "GET /agents").length >= 5, "a refresh after each change");
});

it("lets a Viewer read and refresh, not run agents or configure", async () => {
	const { ann, connection } = await as("viewer");
	await k.holding(ann, k.pi, connection, async (ref, ctx) => {
		assert.equal(ref.configure, undefined);
		assert.equal(ref.start, undefined);
		assert.equal(ref.send, undefined);
		assert.equal(ref.archive, undefined);
		assert.equal(ref.decide, undefined);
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
		await assert.rejects(ref.start!({ task: "x" }, ctx), /Not connected/);
	});
});

it("streams an agent's timeline to a Viewer, connects again after a break, and closes with its last holder", async () => {
	const { ann, connection } = await as("viewer");
	await k.host.root(
		async (ctx) => {
			const feed = await ctx.get(AgentFeed, { workspace: k.pi, connection, agent: "a1" });
			await until(feed.timeline, (t) => t?.live.partial.length === 1, within("the snapshot", ctx));
			streams[0]?.send({ type: "update", append: [{ to: "partial", index: 0, text: "lo" }] });
			await until(
				feed.timeline,
				(t) => t?.live.partial[0]?.type === "text" && t.live.partial[0].text === "hello",
				within("the appended words", ctx),
			);
			assert.equal((await feed.earlier({ through: 1 }, ctx)).entries.length, 1);
			worker.changes = { state: "none" };
			assert.deepEqual(await feed.changes({}, ctx), { state: "none", repos: [], more: 0, capturedAt: 0 });
			const file = { path: "a", status: "added", additions: 1, deletions: 0, patch: "@@ -0,0 +1,1 @@\n+a" };
			worker.changes = { state: "saved", repos: [{ path: "app", files: [file] }], more: 2, capturedAt: 5 };
			assert.deepEqual(await feed.changes({}, ctx), worker.changes);
			streams[0]?.send({
				type: "update",
				entries: [{ id: 3, role: "assistant", parts: [{ type: "text", text: "hello" }] }],
				live: IDLE,
			});
			await until(feed.timeline, (t) => t?.entries.length === 2, within("the answer", ctx));
			streams[0]?.end();
			await until(feed.timeline, (t) => t?.entries.length === 1, within("the next stream's snapshot", ctx));
			assert.equal(streams.length, 2);
		},
		context,
		{ principal: ann },
	);
	while (streams[1]?.closed !== true) await new Promise((resolve) => setImmediate(resolve));
});

it("refuses the feed to someone who may not read the connection", async () => {
	const { connection } = await as("viewer");
	const eve = await k.person("Eve");
	await k.role(k.pi, connection, { kind: "person", person: eve.person }, "none");
	await k.host.root(
		(ctx) => assert.rejects(ctx.get(AgentFeed, { workspace: k.pi, connection, agent: "a1" })),
		context,
		{ principal: eve },
	);
	assert.equal(streams.length, 0);
});

it("archives and restores a cloud session's agent with the session, stopping one at work", async () => {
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
		await settled(true);
		assert.deepEqual(posts(), [`${path}/archive`, `${path}/stop {"tree":true}`, `${path}/archive`]);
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
		assert.deepEqual(
			worker.calls.filter((call) => call.startsWith("POST")).filter((call) => !call.endsWith("/a1/archive")),
			[],
		);
	}, context);
});

/** A page's end of the terminal relay, and the Worker's behind it. */
function terminalEnds() {
	const page = Object.assign(new EventEmitter(), {
		OPEN: 1 as const,
		readyState: 1 as 0 | 1 | 2 | 3,
		bufferedAmount: 0,
		sent: [] as unknown[],
		closed: undefined as number | undefined,
		send: (data: unknown) => void page.sent.push(data),
		close: (code?: number) => {
			if (page.closed !== undefined) return;
			page.closed = code;
			page.readyState = 3;
			page.emit("close");
		},
	});
	const upstream = Object.assign(new EventTarget(), {
		readyState: 0,
		sent: [] as unknown[],
		closed: false,
		send: (data: unknown) => void upstream.sent.push(data),
		close: () => {
			upstream.closed = true;
		},
	});
	const asked: string[] = [];
	const connect = (url: URL, token: string) => {
		asked.push(`${url} ${token}`);
		return upstream as unknown as WebSocket;
	};
	return { page: page as typeof page & Parameters<typeof relay>[0], upstream, asked, connect };
}

it("relays a terminal for a person with Use, until they lose it", async () => {
	const { ann, connection } = await as("participant");
	const { page, upstream, asked, connect } = terminalEnds();
	const request = {
		params: { workspace: k.pi, connection, agent: "a1" },
		query: new URLSearchParams("cols=80&rows=24"),
	};
	await k.host.root(
		async (ctx) => {
			const relaying = relay(page, request, ctx, connect);
			page.emit("message", Buffer.from('{"type":"ping"}'), false);
			await relaying;
			assert.deepEqual(asked, ["wss://worker.example/agents/a1/terminal?cols=80&rows=24 secret-token"]);
			upstream.readyState = 1;
			upstream.dispatchEvent(new Event("open"));
			page.emit("message", Buffer.from("ls"), true);
			assert.deepEqual(upstream.sent, ['{"type":"ping"}', new Uint8Array([108, 115])]);
			upstream.dispatchEvent(new MessageEvent("message", { data: "out" }));
			assert.deepEqual(page.sent, ["out"]);
			await k.role(k.pi, connection, { kind: "person", person: ann.person }, "viewer");
			while (page.closed === undefined) await new Promise((resolve) => setImmediate(resolve));
			assert.equal(page.closed, 4403);
			assert.equal(upstream.closed, true);
		},
		context,
		{ principal: ann },
	);
});

it("relays a desktop, and drops a viewer that falls too far behind", async () => {
	const { ann, connection } = await as("participant");
	const { page, upstream, asked, connect } = terminalEnds();
	const request = {
		params: { workspace: k.pi, connection, agent: "a1", channel: "stream" },
		query: new URLSearchParams(),
	};
	await k.host.root(
		async (ctx) => {
			await relay(page, request, ctx, connect);
			assert.deepEqual(asked, ["wss://worker.example/agents/a1/desktop/stream secret-token"]);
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

it("opens no terminal for someone who may only read", async () => {
	const { ann, connection } = await as("viewer");
	const { page, asked, connect } = terminalEnds();
	const request = { params: { workspace: k.pi, connection, agent: "a1" }, query: new URLSearchParams() };
	await k.host.root((ctx) => relay(page, request, ctx, connect), context, { principal: ann });
	assert.equal(page.closed, 4403);
	assert.deepEqual(asked, []);
	await k.holding(ann, k.pi, connection, async (ref) => assert.equal(ref.terminal, undefined));
});
