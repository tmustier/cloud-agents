import assert from "node:assert/strict";
import { afterEach, beforeEach, it } from "node:test";
import { fileURLToPath } from "node:url";
import {
	type Ctx,
	BACKGROUND_CONTEXT as context,
	type PiRoamPrincipal,
	Request,
	type RequestId,
	RequestInbox,
	type SessionId,
	sessionOf,
} from "@earendil-works/pi-roam/v1";
import { type KindServer, kindServer, within } from "@earendil-works/pi-roam/v1/testing";
import type { TokenVault } from "../connection.ts";
import { ConnectionKind } from "../contract.ts";
import { sentFile } from "../file-route.ts";
import { PlacementStore } from "../placements.ts";
import { cloudPlugin } from "../plugin.ts";
import { ApprovalRequest, QuestionRequest, SETTLED_ELSEWHERE } from "../requests.ts";
import { connectionServer } from "../server.ts";

const ROOT = fileURLToPath(new URL("../", import.meta.url));
const SESSION = "01a29e82-ee51-77d1-a846-da127078d74d" as SessionId;

const lunch = {
	id: "q1",
	question: "Which lunch?",
	why: "Both deliver by 12:30.",
	pick: "Pizza",
	options: [{ label: "Pizza", about: "9 pounds a head." }, { label: "Sushi" }],
	at: 5,
};
const worker = {
	posts: [] as string[],
	asks: [] as Record<string, unknown>[],
	approvals: [] as Record<string, unknown>[],
	files: new Map<string, Uint8Array>(),
	away: false,
};
const fakeFetch = async (input: string, init?: RequestInit) => {
	const method = init?.method ?? "GET";
	const { pathname: path, searchParams: query } = new URL(input);
	const body = typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
	if (worker.away) return new Response("away", { status: 503, statusText: "Service Unavailable" });
	if (method === "POST") worker.posts.push(`${path} ${JSON.stringify(body)}`);
	if (method === "GET" && path === "/agents") {
		const a1 = {
			id: "a1",
			name: "a1",
			task: "t",
			model: "m",
			status: "idle",
			pendingApprovals: worker.approvals.length,
			usageCost: 0,
			createdAt: 1,
			updatedAt: 1,
			asks: worker.asks,
		};
		return Response.json({ agents: [a1], approvals: worker.approvals, cursor: "one/1" });
	}
	if (method === "POST" && path === "/agents/a1/messages") {
		const ids: string[] = body.answers.map((one: { id: string }) => one.id);
		if (!ids.every((id) => worker.asks.some((ask) => ask.id === id))) {
			return Response.json({ error: "This question is not open any more." }, { status: 409 });
		}
		worker.asks = worker.asks.filter((ask) => !ids.includes(String(ask.id)));
		return Response.json({ operationId: "op1" });
	}
	if (method === "POST" && path === "/agents/a1/skip") {
		worker.asks = worker.asks.filter((ask) => !body.ids.includes(ask.id));
		return Response.json({ ok: true });
	}
	if (method === "POST" && path.startsWith("/approvals/")) {
		worker.approvals = worker.approvals.filter((one) => `/approvals/${one.key}` !== path);
		return Response.json({ ok: true });
	}
	const file = /^\/files\/(\w+)$/.exec(path);
	const bytes = file && worker.files.get(`${file[1]}${query.get("as") === "page" ? "?page" : ""}`);
	if (method === "GET" && bytes && query.get("agent") === "a1") {
		return new Response(bytes.slice(), { headers: { "content-length": String(bytes.byteLength) } });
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
	worker.posts = [];
	worker.asks = [];
	worker.approvals = [];
	worker.files.clear();
	worker.away = false;
	k = await kindServer(
		{ name: cloudPlugin.name, root: ROOT, server: connectionServer(fakeFetch, memoryVault) },
		ConnectionKind,
		context,
	);
});
afterEach(() => k.close());

type Ref = Parameters<Parameters<typeof k.holding>[3]>[0];
let made: Awaited<ReturnType<typeof k.thingIn>>;

/** Ann, who may use the connection and is in the session that shows agent `a1`. */
async function shown<T>(fn: (ref: Ref, ctx: Ctx<PiRoamPrincipal>, session: SessionId) => Promise<T>): Promise<T> {
	const workspace = await k.workspace(SESSION);
	const session = sessionOf(workspace);
	const ann = await k.person("Ann", workspace);
	const connection = await k.thingIn(k.pi);
	made = connection;
	await k.role(k.pi, connection, { kind: "person", person: ann.person }, "admin");
	await k.role(workspace, workspace, { kind: "agent", session }, "editor");
	await k.host.root(async (ctx) => {
		const store = await ctx.get(PlacementStore, {});
		await store.set({ session, placement: { at: "cloud", connection, agent: "a1", archived: false } }, ctx);
	}, context);
	return k.holding(ann, k.pi, connection, async (ref, ctx) => {
		await ref.configure!({ url: "https://worker.example", token: "secret-token" }, ctx);
		return fn(ref, ctx, session);
	});
}

async function waitingFor(ctx: Ctx<PiRoamPrincipal>) {
	const inbox = await ctx.get(RequestInbox, {});
	return (await inbox.actionablePage({ limit: 100 }, ctx)).rows;
}

/** Reads the Worker's list until `done` says Pi and the Worker agree. */
async function settled(ref: Ref, ctx: Ctx<PiRoamPrincipal>, what: string, done: () => boolean | Promise<boolean>) {
	const deadline = within(what, ctx);
	while (!(await done())) {
		await ref.refresh!(deadline);
		await new Promise((resolve) => setTimeout(resolve, 20));
	}
}

const respond = async (request: RequestId, ctx: Ctx<PiRoamPrincipal>) => ctx.get(Request, { request });

it("puts an agent's open question in the Inbox of its session's people, and answers the Worker's own question", async () => {
	worker.asks = [lunch];
	await shown(async (ref, ctx, session) => {
		await ref.refresh!(ctx);
		const [row, ...others] = await waitingFor(ctx);
		assert.deepEqual(others, []);
		assert.equal(row?.type, QuestionRequest.name);
		assert.equal(row?.workspace, session);
		assert.equal(row?.why, lunch.why);
		assert.deepEqual(row?.input, {
			agent: "a1",
			id: "q1",
			question: lunch.question,
			options: lunch.options,
			pick: "Pizza",
		});
		await ref.refresh!(ctx);
		assert.equal((await waitingFor(ctx)).length, 1, "a second read asks nothing twice");
		await (await respond(row.request, ctx)).answer!({ answer: { text: "Sushi" } }, ctx);
		await settled(ref, ctx, "the answer to reach the Worker", () => worker.posts.length > 0);
		assert.deepEqual(worker.posts, ['/agents/a1/messages {"answers":[{"id":"q1","text":"Sushi"}]}']);
		assert.deepEqual(await waitingFor(ctx), []);
	});
});

it("tells the Worker an answer given while it was away, once, with the next read that reaches it", async () => {
	worker.asks = [lunch];
	await shown(async (ref, ctx) => {
		await ref.refresh!(ctx);
		const [row] = await waitingFor(ctx);
		assert.ok(row);
		worker.away = true;
		await (await respond(row.request, ctx)).answer!({ answer: { text: "Pizza" } }, ctx);
		await ref.refresh!(ctx);
		assert.deepEqual(worker.posts, []);
		assert.deepEqual(await waitingFor(ctx), [], "answered in Pi, it waits for nobody there");
		worker.away = false;
		await ref.refresh!(ctx);
		await ref.refresh!(ctx);
		assert.deepEqual(worker.posts, ['/agents/a1/messages {"answers":[{"id":"q1","text":"Pizza"}]}']);
		assert.deepEqual(ref.agents!.value[0]?.asks ?? [], [], "the read after telling has the question closed");
	});
});

it("closes the Worker's question when a person declines it in Pi", async () => {
	worker.asks = [lunch];
	await shown(async (ref, ctx) => {
		await ref.refresh!(ctx);
		const [row] = await waitingFor(ctx);
		assert.ok(row);
		await (await respond(row.request, ctx)).decline!({}, ctx);
		await settled(ref, ctx, "the skip to reach the Worker", () => worker.posts.length > 0);
		assert.deepEqual(worker.posts, ['/agents/a1/skip {"ids":["q1"]}']);
	});
});

it("tells the Worker nothing when a page closes a request that was settled elsewhere, and asks a new question anew", async () => {
	worker.asks = [lunch];
	await shown(async (ref, ctx) => {
		await ref.refresh!(ctx);
		const [row] = await waitingFor(ctx);
		assert.ok(row);
		worker.asks = [];
		await ref.refresh!(ctx);
		await (await respond(row.request, ctx)).decline!({ why: SETTLED_ELSEWHERE }, ctx);
		assert.deepEqual(await waitingFor(ctx), []);
		worker.asks = [{ ...lunch, id: "q2" }];
		await settled(ref, ctx, "the next question", async () => (await waitingFor(ctx)).length === 1);
		assert.deepEqual(worker.posts, []);
	});
});

it("leaves a question that wants a secret, a sign-in or a page filled in to the web page", async () => {
	worker.asks = [{ ...lunch, options: [], secret: { name: "STRIPE_KEY", use: { kind: "env" } } }];
	await shown(async (ref, ctx) => {
		await ref.refresh!(ctx);
		assert.deepEqual(await waitingFor(ctx), []);
		assert.equal(ref.agents!.value[0]?.asks?.[0]?.form, "secret");
	});
});

it("puts a call that waits for a yes in the Inbox, and decides it at the Worker", async () => {
	const call = { key: "k1", agentId: "a1", taskId: "7", tool: "slack__send", arguments: { text: "hi" }, createdAt: 5 };
	worker.approvals = [{ ...call, until: Date.now() + 60_000 }];
	await shown(async (ref, ctx, session) => {
		await ref.refresh!(ctx);
		const [row] = await waitingFor(ctx);
		assert.equal(row?.type, ApprovalRequest.name);
		assert.equal(row?.workspace, session);
		await (await respond(row.request, ctx)).answer!({ answer: { allow: false, reason: "Not yet" } }, ctx);
		await settled(ref, ctx, "the decision to reach the Worker", () => worker.posts.length > 0);
		assert.deepEqual(worker.posts, ['/approvals/k1 {"agentId":"a1","taskId":"7","allow":false,"reason":"Not yet"}']);
	});
});

it("serves a file an agent sent to those who may use the connection, a web page framed off the network", async () => {
	worker.files.set("f1", new TextEncoder().encode("<svg/>"));
	worker.files.set("f1?page", new TextEncoder().encode("<!doctype html><p>framed</p>"));
	worker.files.set("big", new Uint8Array(51 * 1024 * 1024));
	await shown(async (_ref, ctx) => {
		const at = (file: string, as: string) => ({
			params: { workspace: k.pi, connection: made, agent: "a1", file, as },
			framer: undefined,
		});
		const file = await sentFile(at("f1", "file"), ctx, fakeFetch);
		assert.ok(file.kind === "bytes" && file.inline === true && file.size === 6);
		assert.equal(new TextDecoder().decode(await file.read(0, 6, ctx)), "<svg/>");
		const page = await sentFile(at("f1", "page"), ctx, fakeFetch);
		assert.ok(page.kind === "html");
		assert.equal(page.body, "<!doctype html><p>framed</p>");
		const policy = String(page.headers?.["Content-Security-Policy"]);
		assert.match(policy, /default-src 'none'/);
		assert.match(policy, /sandbox allow-scripts/);
		assert.match(policy, /frame-ancestors 'self'$/);
		assert.deepEqual(await sentFile(at("none", "file"), ctx, fakeFetch), { kind: "error", status: 404 });
		assert.deepEqual(await sentFile(at("big", "file"), ctx, fakeFetch), { kind: "error", status: 502 });
		assert.deepEqual(await sentFile(at("f1", "else"), ctx, fakeFetch), { kind: "error", status: 404 });
		const bob = await k.person("Bob");
		await k.role(k.pi, made, { kind: "person", person: bob.person }, "viewer");
		const refused = await k.holding(bob, k.pi, made, (_viewer, looking) =>
			sentFile(at("f1", "file"), looking, fakeFetch),
		);
		assert.deepEqual(refused, { kind: "error", status: 403 });
	});
});
