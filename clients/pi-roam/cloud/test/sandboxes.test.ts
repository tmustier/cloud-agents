import assert from "node:assert/strict";
import { type ChildProcess, spawn } from "node:child_process";
import { tmpdir } from "node:os";
import { afterEach, it } from "node:test";
import type { RemoteTerminal } from "@earendil-works/pi-roam/v1/server";
import { cloudTerminals } from "../cloud-machine.ts";
import { Sandboxes } from "../sandboxes.ts";

const S1 = "01a29e82-ee51-77d1-a846-da127078d74d";
// The daemon the sandboxes run, from the Worker's own dependencies.
const DAEMON = new URL(import.meta.resolve("../../../../node_modules/@earendil-works/pi-env/dist/index.js"));
const { localDaemon } = (await import(DAEMON.href)) as { localDaemon: () => string };
const SCOPE = `test:${process.pid}`;
const MINUTE = 60_000;

/** The Worker's end of a sandbox socket, with a real daemon on this machine behind it. */
class DaemonSocket extends EventTarget {
	binaryType = "arraybuffer";
	readyState: number = WebSocket.OPEN;
	acked = 0;
	readonly #daemon: ChildProcess;

	constructor(url: string) {
		super();
		const token = new URL(url).searchParams.get("token") ?? "";
		this.#daemon = spawn(localDaemon(), ["serve", "--token", token], { stdio: ["pipe", "pipe", "ignore"] });
		this.#daemon.stdout?.on("data", (chunk: Buffer) => {
			this.dispatchEvent(new MessageEvent("message", { data: Uint8Array.from(chunk).buffer }));
		});
		this.#daemon.once("exit", () => this.close());
	}

	send(data: string | Uint8Array): void {
		if (typeof data === "string") this.acked += Number(data);
		else this.#daemon.stdin?.write(data);
	}

	close(): void {
		if (this.readyState === WebSocket.CLOSED) return;
		this.readyState = WebSocket.CLOSED;
		this.#daemon.kill();
		this.dispatchEvent(Object.assign(new Event("close"), { reason: "" }));
	}
}

function setUp() {
	const sockets: DaemonSocket[] = [];
	const state = { now: 0, awake: true };
	const sandboxes = new Sandboxes({
		address: async () => ({ url: "https://worker.test", token: "secret", agent: S1 }),
		connect: (url, token) => {
			assert.equal(token, "secret");
			assert.ok(url.startsWith(`wss://worker.test/sessions/${S1}/machine?token=`));
			const socket = new DaemonSocket(url);
			sockets.push(socket);
			return socket as unknown as WebSocket;
		},
		fetch: async () => Response.json({ sandbox: state.awake }),
		now: () => state.now,
	});
	open.push(sandboxes);
	return { sandboxes, sockets, state, terminals: cloudTerminals(sandboxes) };
}

const open: Sandboxes[] = [];
afterEach(() => {
	for (const sandboxes of open.splice(0)) sandboxes.close();
});

async function shell(sandboxes: Sandboxes, argv = ["/bin/sh"]) {
	let output = "";
	const remote = await sandboxes.openTerminal(S1, {
		cwd: tmpdir(),
		argv,
		env: { TERM: "xterm", PS1: "ready$ " },
		cols: 80,
		rows: 24,
		keep: { scope: SCOPE },
		onData: (bytes) => {
			output += new TextDecoder().decode(bytes);
		},
	});
	return {
		remote,
		shows: (text: string | RegExp) =>
			eventually(() => (typeof text === "string" ? output.includes(text) : text.test(output))),
	};
}

async function eventually(check: () => boolean | Promise<boolean>): Promise<void> {
	const until = Date.now() + 10_000;
	while (!(await check())) {
		assert.ok(Date.now() < until, "waited too long");
		await new Promise((resolve) => setTimeout(resolve, 20));
	}
}

const id = (remote: RemoteTerminal) => remote.kept ?? "";
const live = (sockets: DaemonSocket[]) => sockets.filter((s) => s.readyState === WebSocket.OPEN).length;

it("finds a terminal again after its connection was lost", async () => {
	const { sandboxes, sockets, terminals } = setUp();
	const { remote, shows } = await shell(sandboxes);
	assert.ok(id(remote).startsWith(`${S1}.`));
	remote.write("echo a$((40 + 2))b\n");
	await shows("a42b");
	sockets[0]?.close();
	await assert.rejects(remote.exited);

	let replay = "";
	const again = await terminals.attach({
		scope: SCOPE,
		id: id(remote),
		onData: (bytes) => {
			replay += new TextDecoder().decode(bytes);
		},
	});
	await eventually(() => replay.includes("a42b"));
	assert.equal(sockets.length, 2);
	assert.deepEqual(
		(await terminals.list(SCOPE)).map((terminal) => terminal.id),
		[id(remote)],
	);
	await terminals.close(SCOPE, id(again));
	await again.exited;
});

it("lets a sleeping sandbox sleep when Pi asks for its terminals", async () => {
	const { sockets, state, terminals } = setUp();
	state.awake = false;
	await assert.rejects(terminals.attach({ scope: SCOPE, id: `${S1}.abc`, onData: () => {} }), { code: "ENOENT" });
	await assert.rejects(terminals.close(SCOPE, `${S1}.abc`), { code: "ENOENT" });
	assert.equal(sockets.length, 0);
});

it("closes a connection nobody uses", async () => {
	const { sandboxes, sockets, state } = setUp();
	const { remote } = await shell(sandboxes, ["/usr/bin/true"]);
	await remote.exited;
	state.now += MINUTE;
	await sandboxes.rest();
	assert.equal(live(sockets), 1);
	state.now += 2 * MINUTE;
	await sandboxes.rest();
	assert.equal(live(sockets), 0);
});

it("closes a terminal left at its prompt, but not one that runs something", async () => {
	const { sandboxes, sockets, state } = setUp();
	const { remote, shows } = await shell(sandboxes, ["/bin/bash", "--norc", "-i"]);
	remote.write("echo start; sleep 60\n");
	await shows("start\r\n");
	await eventually(async () => (await remote.foreground()).kind === "job");
	state.now += 31 * MINUTE;
	await sandboxes.rest();
	assert.equal(live(sockets), 1);

	remote.write("\x03");
	await shows(/\^C[\s\S]*ready\$ $/);
	await eventually(async () => (await remote.foreground()).kind === "program");
	state.now += 29 * MINUTE;
	await sandboxes.rest();
	assert.equal(live(sockets), 1);
	state.now += 2 * MINUTE;
	await sandboxes.rest();
	assert.equal(typeof (await remote.exited), "number");
	assert.equal(live(sockets), 0);
});

it("serializes overlapping rest() calls with an explicit reaping guard", async () => {
	const { sandboxes, sockets, state } = setUp();
	const { remote, shows } = await shell(sandboxes, ["/bin/bash", "--norc", "-i"]);
	remote.write("echo ready\n");
	await shows("ready\r\n");
	await eventually(async () => (await remote.foreground()).kind === "program");
	state.now += 31 * MINUTE;
	assert.equal(sandboxes.reapState, "idle");
	const first = sandboxes.rest();
	assert.equal(sandboxes.reapState, "reaping");
	const second = sandboxes.rest();
	assert.equal(first, second);
	await Promise.all([first, second]);
	assert.equal(sandboxes.reapState, "idle");
	assert.equal(live(sockets), 0);
});
