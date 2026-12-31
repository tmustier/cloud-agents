import {
	attachTerminal,
	Connection,
	closeTerminal,
	type ExecutionEnv,
	FileError,
	listTerminals,
	openTerminal,
	RemoteExecutionEnv,
	type RemoteTerminal,
} from "@earendil-works/pi-roam/v1/server";
import type { KeptTerminals } from "@earendil-works/pi-roam/v1/server/environments";

export type Address = { readonly url: string; readonly token: string; readonly agent: string };
export type Connect = (url: string, token: string) => WebSocket;
export type ReapState = { readonly kind: "idle" } | { readonly kind: "reaping"; readonly promise: Promise<void> };

const CHECK_MS = 30_000;
// agent-default (not a user rule): 2026-12-22 — how long an unused connection to a sandbox stays open, which keeps it awake.
const IDLE_MS = 2 * 60_000;
// agent-default (not a user rule): 2026-12-22 — how long a terminal waits at its prompt before it is closed.
const TERMINAL_IDLE_MS = 30 * 60_000;
const STATUS_TIMEOUT_MS = 20_000;
/** A Worker refuses larger WebSocket messages than 1 MiB. */
const MESSAGE_BYTES = 512 * 1024;
const ACK_BYTES = 256 * 1024;
/** Requests that say nothing about someone using the sandbox: a terminal's own life, and looking at what it runs. */
const PASSIVE = new Set(["pty", "ptyAttach", "ptyForeground", "ptyList"]);

type Options = {
	/** The Worker and token of a cloud session; none when it isn't one. */
	readonly address: (session: string) => Promise<Address | undefined>;
	readonly connect: Connect;
	readonly fetch?: typeof fetch;
	readonly now?: () => number;
};

class Sandbox extends Connection {
	usedAt = 0;
	working = 0;
	readonly terminals = new Map<string, { readonly remote: RemoteTerminal; readonly scope: string }>();
	readonly #now: () => number;

	constructor(options: ConstructorParameters<typeof Connection>[0], now: () => number) {
		super(options);
		this.#now = now;
		this.used();
	}

	used(): void {
		this.usedAt = this.#now();
	}

	override async request(...args: Parameters<Connection["request"]>): ReturnType<Connection["request"]> {
		if (PASSIVE.has(args[0])) return super.request(...args);
		this.working++;
		try {
			return await super.request(...args);
		} finally {
			this.working--;
			this.used();
		}
	}
}

/** This Pi's connections to its cloud sessions' sandboxes, each opened when something needs it and closed once unused. */
export class Sandboxes {
	readonly #options: Options;
	readonly #now: () => number;
	readonly #open = new Map<string, Sandbox>();
	#reap: ReapState = { kind: "idle" };
	#timer: ReturnType<typeof setInterval> | undefined;

	constructor(options: Options) {
		this.#options = options;
		this.#now = options.now ?? Date.now;
	}

	files(session: string): ExecutionEnv {
		return new RemoteExecutionEnv({
			connection: this.#at(session),
			id: `cloud:${session}`,
			cwd: "/",
		});
	}

	async openTerminal(session: string, options: Parameters<KeptTerminals["open"]>[0]): Promise<RemoteTerminal> {
		const sandbox = this.#at(session);
		const remote = await openTerminal(sandbox, { ...options, onData: heard(sandbox, options.onData) });
		return this.#follow(session, sandbox, remote, options.keep?.scope);
	}

	/** Attaches to a terminal that still runs. A sandbox that stopped took its terminals with it, and stays asleep. */
	async attachTerminal(session: string, options: Parameters<KeptTerminals["attach"]>[0]): Promise<RemoteTerminal> {
		if (!(await this.#awake(session))) throw gone();
		const sandbox = this.#at(session);
		const remote = await attachTerminal(sandbox, { ...options, onData: heard(sandbox, options.onData) });
		return this.#follow(session, sandbox, remote, options.scope);
	}

	async listTerminals(scope: string) {
		const lists = [...this.#open].map(async ([session, sandbox]) =>
			(await listTerminals(sandbox, scope)).map((terminal) => ({ ...terminal, id: `${session}.${terminal.id}` })),
		);
		return (await Promise.all(lists)).flat();
	}

	async closeTerminal(session: string, scope: string, id: string): Promise<void> {
		if (!(await this.#awake(session))) throw gone();
		await closeTerminal(this.#at(session), scope, id);
	}

	close(): void {
		for (const session of [...this.#open.keys()]) this.#drop(session);
	}

	get reapState(): ReapState["kind"] {
		return this.#reap.kind;
	}

	/** Lets go of the sandboxes nobody uses. A terminal keeps its sandbox while it runs something or was used lately. */
	rest(): Promise<void> {
		if (this.#reap.kind === "reaping") return this.#reap.promise;
		const promise = this.#reapIdle().finally(() => {
			if (this.#reap.kind === "reaping" && this.#reap.promise === promise) {
				this.#reap = { kind: "idle" };
			}
		});
		this.#reap = { kind: "reaping", promise };
		return promise;
	}

	async #reapIdle(): Promise<void> {
		await Promise.all(
			[...this.#open].map(async ([session, sandbox]) => {
				const idle = () => sandbox.working === 0 && this.#now() - sandbox.usedAt >= limit;
				const limit = sandbox.terminals.size === 0 ? IDLE_MS : TERMINAL_IDLE_MS;
				if (!idle()) return;
				const terminals = [...sandbox.terminals];
				const fronts = await Promise.all(
					terminals.map(([, { remote }]) => remote.foreground().catch(() => undefined)),
				);
				if (fronts.some((front) => front !== undefined && front.kind !== "program")) return;
				if (!idle() || this.#open.get(session) !== sandbox) return;
				await Promise.allSettled(
					terminals.map(async ([id, { scope, remote }]) => {
						await closeTerminal(sandbox, scope, id);
						await remote.exited;
					}),
				);
				if (this.#open.get(session) === sandbox) this.#drop(session);
			}),
		);
	}

	#at(session: string): Sandbox {
		const open = this.#open.get(session);
		if (open !== undefined) return open;
		const { address, connect } = this.#options;
		const sandbox = new Sandbox(
			{
				transport: async (token, events) => {
					const worker = await this.#addressOf(session, address);
					// A session's files may be wanted before its worker first connected, which is what makes its agent.
					const shown = worker.agent === session ? "" : `&agent=${encodeURIComponent(worker.agent)}`;
					const path = `sessions/${encodeURIComponent(session)}/machine?token=${token}${shown}`;
					return openTransport(connect(`${worker.url.replace(/^http/, "ws")}/${path}`, worker.token), events);
				},
			},
			this.#now,
		);
		this.#open.set(session, sandbox);
		if (this.#timer === undefined) {
			this.#timer = setInterval(() => void this.rest(), CHECK_MS);
			this.#timer.unref();
		}
		return sandbox;
	}

	#drop(session: string): void {
		void this.#open.get(session)?.close();
		this.#open.delete(session);
		if (this.#open.size === 0) {
			clearInterval(this.#timer);
			this.#timer = undefined;
		}
	}

	#follow(session: string, sandbox: Sandbox, remote: RemoteTerminal, scope = ""): RemoteTerminal {
		const id = remote.kept;
		if (id === undefined) return remote;
		const entry = { remote, scope };
		sandbox.terminals.set(id, entry);
		const forget = () => {
			if (sandbox.terminals.get(id) === entry) sandbox.terminals.delete(id);
		};
		remote.exited.then(forget, forget);
		return named(remote, `${session}.${id}`);
	}

	async #addressOf(session: string, address: Options["address"]): Promise<Address> {
		const worker = await address(session);
		if (worker === undefined) throw new FileError("not_found", "This session has no cloud sandbox yet.");
		return worker;
	}

	async #awake(session: string): Promise<boolean> {
		const worker = await this.#options.address(session);
		if (worker === undefined) return false;
		const response = await (this.#options.fetch ?? fetch)(
			`${worker.url}/agents/${encodeURIComponent(worker.agent)}`,
			{
				headers: { authorization: `Bearer ${worker.token}` },
				signal: AbortSignal.timeout(STATUS_TIMEOUT_MS),
			},
		);
		if (response.status === 404) return false;
		if (!response.ok) throw new Error(`The Worker answered ${response.status}`);
		return ((await response.json()) as { sandbox?: unknown }).sandbox === true;
	}
}

function heard(sandbox: Sandbox, onData: (bytes: Uint8Array, offset: number) => void) {
	return (bytes: Uint8Array, offset: number) => {
		sandbox.used();
		onData(bytes, offset);
	};
}

/** `remote` under an id that says whose sandbox it is in. A class with private fields only works as its own `this`. */
function named(remote: RemoteTerminal, kept: string): RemoteTerminal {
	return new Proxy(remote, {
		get: (target, key) => {
			if (key === "kept") return kept;
			const value: unknown = Reflect.get(target, key, target);
			return typeof value === "function" ? value.bind(target) : value;
		},
	});
}

/** pi-env's own code for a terminal that is no longer there. */
export function gone(): Error {
	return Object.assign(new Error("The sandbox stopped, and its terminals with it."), { code: "ENOENT" });
}

type TransportOption = Extract<ConstructorParameters<typeof Connection>[0], { transport: unknown }>["transport"];
type Transport = NonNullable<TransportOption>;

/** Resolves once the daemon first speaks, as a sandbox may take longer to wake than pi-env waits for its daemon. */
function openTransport(socket: WebSocket, events: Parameters<Transport>[1]): ReturnType<Transport> {
	socket.binaryType = "arraybuffer";
	let taken = 0;
	return new Promise((resolve, reject) => {
		let ready: Promise<void> | undefined;
		const transport = {
			write: (bytes: Uint8Array) => {
				if (socket.readyState !== WebSocket.OPEN) return;
				for (let at = 0; at < bytes.byteLength; at += MESSAGE_BYTES)
					socket.send(Uint8Array.from(bytes.subarray(at, at + MESSAGE_BYTES)));
			},
			close: () => socket.close(),
		};
		socket.addEventListener("message", ({ data }) => {
			if (!(data instanceof ArrayBuffer)) return;
			if (ready === undefined) {
				resolve(transport);
				ready = new Promise((done) => setImmediate(done));
			}
			void ready.then(() => events.data(new Uint8Array(data)));
			taken += data.byteLength;
			if (taken >= ACK_BYTES) {
				socket.send(String(taken));
				taken = 0;
			}
		});
		socket.addEventListener("close", ({ reason }) => {
			const why = reason || "The connection to the session's sandbox was lost.";
			if (ready === undefined) reject(new Error(why));
			else void ready.then(() => events.end(why));
		});
		// A close event always follows, and says why where the Worker did.
		socket.addEventListener("error", () => {});
	});
}
