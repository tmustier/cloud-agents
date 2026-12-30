import assert from "node:assert/strict";
import { cp, mkdtemp, rm, symlink } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, relative, sep } from "node:path";
import { afterEach, beforeEach, it } from "node:test";
import { fileURLToPath } from "node:url";
import { BACKGROUND_CONTEXT as context, until } from "@earendil-works/pi-roam/v1";
import { OneThing, Things } from "@earendil-works/pi-roam/v1/server";
import {
	owner,
	TEST_MODEL_PROVIDER,
	type TestHarness,
	type TestServer,
	testHarness,
	testServer,
	within,
} from "@earendil-works/pi-roam/v1/testing";
import { fauxAssistantMessage, fauxText, fauxToolCall } from "@earendil-works/pi-roam/v1/worker";
import { type ConnectionId, ConnectionKind } from "../contract.ts";

const SOURCE = fileURLToPath(new URL("../../", import.meta.url));

/**
 * The repository, with both its plugins, in a folder of its own. A real server refuses it where it is, for its `node_modules` hold the server's own
 * plugins.
 */
async function copied(): Promise<string> {
	const root = await mkdtemp(join(tmpdir(), "cloud-plugin-"));
	const copy = join(root, "pi-roam");
	await cp(SOURCE, copy, {
		recursive: true,
		filter: (from) => {
			const parts = relative(SOURCE, from).split(sep);
			return parts[0] !== "node_modules" && !parts.includes("test");
		},
	});
	await symlink(join(SOURCE, "node_modules"), join(copy, "node_modules"));
	return copy;
}
const A1 = "01a29e82-ee51-77d1-a846-da127078d74d";
const A2 = "01a29e92-a30e-77d1-a846-dd0a5c6a8667";
const NEW = "01a2b281-0000-77d1-a846-dd0a5c6a8667";

const agent = (id: string, createdAt: number) => ({
	id,
	name: `agent ${createdAt}`,
	task: "t",
	model: "anthropic/m",
	status: "idle",
	pendingApprovals: 0,
	usageCost: 0.5,
	createdAt,
	updatedAt: createdAt,
});

/** Stands in for the Worker, over HTTP as Pi reaches it. */
const cloud = {
	calls: [] as string[],
	agents: [] as Record<string, unknown>[],
	server: undefined as Server | undefined,
	url: "",
};

function answerOf(method: string, path: string, body: Record<string, unknown>): unknown {
	if (method === "GET" && path === "/agents") return cloud.agents;
	if (method === "GET" && path === "/approvals") return [];
	if (method === "POST" && path === "/agents") {
		const made = { ...agent(NEW, Date.now()), name: "Count", operationId: `task:${NEW}` };
		cloud.agents.push({ ...made, task: body.task });
		return made;
	}
	if (method === "POST" && path.endsWith("/messages")) return { operationId: "op1", accepted: true };
	if (method === "GET" && path.includes("/wait/")) return { status: "done", text: "Seven files." };
	return { ok: true };
}

let t: TestServer;
let h: TestHarness;
let root: string;
beforeEach(async () => {
	root = await copied();
	cloud.calls = [];
	cloud.agents = [
		{ ...agent(A1, 1), needsYou: "question", replies: ["Yes", "No"], unread: true, repo: "ann/site" },
		{ ...agent(A2, 2), parentId: A1, archivedAt: 5 },
	];
	const server = createServer((request, response) => {
		let text = "";
		request.on("data", (chunk: Buffer) => {
			text += chunk.toString();
		});
		request.on("end", () => {
			const path = new URL(request.url ?? "/", "http://worker").pathname;
			cloud.calls.push(`${request.method} ${path}${text === "" ? "" : ` ${text}`}`);
			const allowed = request.headers.authorization === "Bearer secret-token";
			const answer = allowed
				? answerOf(request.method ?? "GET", path, text === "" ? {} : JSON.parse(text))
				: { error: "unauthorised" };
			response.writeHead(allowed ? 200 : 401, { "content-type": "application/json" });
			response.end(JSON.stringify(answer));
		});
	});
	// A session's own connection to its agent, which this stand-in doesn't serve.
	server.on("upgrade", (_request, socket) => socket.destroy());
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	cloud.server = server;
	cloud.url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
	t = await testServer({ plugins: [root, TEST_MODEL_PROVIDER] }, context);
	h = await testHarness(t, { plugins: [root] }, context);
	const principal = await owner(t, context);
	await t.host.root(
		async (ctx) => {
			const pi = await (await ctx.get(Things, {})).pi({}, ctx);
			const seeded = (await ctx.get(OneThing, { kind: ConnectionKind.name })).thing;
			const thing = (await until(seeded, (id) => id !== "", within("the connection", ctx))) as ConnectionId;
			const connection = await ctx.get(ConnectionKind.contract, { workspace: pi, thing });
			await connection.configure!({ url: cloud.url, token: "secret-token" }, ctx);
		},
		context,
		{ principal },
	);
});
afterEach(async () => {
	try {
		await h?.close(context);
	} finally {
		await t?.close(context);
		cloud.server?.closeAllConnections();
		cloud.server?.close();
		await rm(dirname(root), { recursive: true, force: true });
	}
});

const FIND =
	'const [{ thing: connection }] = await tools.pi__things__workspace__things({ kind: "tmustier__cloud__connection" });';

async function run(code: string): Promise<unknown> {
	h.respond([
		fauxAssistantMessage([fauxToolCall("codemode", { code: `${FIND} ${code}` })], { stopReason: "toolUse" }),
		fauxAssistantMessage([fauxText("Done.")]),
	]);
	assert.equal((await h.ask("Go on.", context)).status, "done");
	const text = h.results().at(-1)?.text ?? "";
	const from = text.search(/[[{]/);
	return from === -1 ? text : JSON.parse(text.slice(from));
}

it("lists the cloud agents with what each needs, leaving the archived out unless asked", async () => {
	const rows = (await run("return await tools.tmustier__cloud__connection__agents({ connection });")) as {
		session?: string;
	}[];
	const [{ session, ...first } = {}] = rows;
	assert.match(
		session ?? "",
		/^[0-9a-f-]{36}$/,
		"an agent started outside Pi has its session as soon as it is listed",
	);
	assert.deepEqual(
		[first],
		[
			{
				agent: A1,
				name: "agent 1",
				status: "idle",
				needsYou: "question",
				replies: ["Yes", "No"],
				unread: true,
				repo: "ann/site",
				approvals: 0,
				cost: 0.5,
				updatedAt: 1,
				archived: false,
			},
		],
	);
	const all = (await run(
		"return await tools.tmustier__cloud__connection__agents({ connection, archived: true });",
	)) as { agent: string; parent?: string; archived: boolean }[];
	assert.deepEqual(
		all.map((row) => [row.agent, row.parent, row.archived]),
		[
			[A2, A1, true],
			[A1, undefined, false],
		],
	);
});

it("starts an agent with a session that shows it, waits for its answer, messages and stops it", async () => {
	const done = (await run(
		'const started = await tools.tmustier__cloud__connection__start({ connection, task: "Count the files", repo: "ann/site" }); ' +
			"const { agent, operation } = started; " +
			"const first = await tools.tmustier__cloud__connection__wait({ connection, agent, operation }); " +
			'const next = await tools.tmustier__cloud__connection__send({ connection, agent, text: "And the folders?" }); ' +
			"await tools.tmustier__cloud__connection__abort({ connection, agent }); " +
			"await tools.tmustier__cloud__connection__stop({ connection, agent, tree: true }); " +
			"const [row] = await tools.tmustier__cloud__connection__agents({ connection }); " +
			"return { started, first, next, shown: row.session };",
	)) as { started: { agent: string; session: string; operation: string }; shown: string };
	assert.deepEqual(done, {
		started: { agent: NEW, session: done.started.session, operation: `task:${NEW}` },
		first: { status: "done", text: "Seven files." },
		next: { operation: "op1" },
		shown: done.started.session,
	});
	assert.deepEqual(
		cloud.calls.filter((call) => call.startsWith("POST")),
		[
			'POST /agents {"task":"Count the files","repo":"ann/site"}',
			`POST /agents/${NEW}/messages {"text":"And the folders?","steer":false}`,
			`POST /agents/${NEW}/abort`,
			`POST /agents/${NEW}/stop {"tree":true}`,
		],
	);
});
