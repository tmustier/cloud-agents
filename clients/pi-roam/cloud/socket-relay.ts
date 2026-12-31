import {
	type Ctx,
	checkValue,
	contribute,
	type FacetHost,
	obj,
	oneOf,
	type PiRoamPrincipal,
	type Static,
	str,
	WorkspaceId,
} from "@earendil-works/pi-roam/v1";
import { callerKey, Gives, Http, type HttpRequest, type WebSocketHandle } from "@earendil-works/pi-roam/v1/server";
import { CLOSED } from "../shared/terminal-protocol.ts";
import { ConnectionId, ConnectionKind } from "./contract.ts";
import { cloudPlugin } from "./plugin.ts";
import { WorkerAddress } from "./worker-address.ts";

const PATH = cloudPlugin.route("desktop");
/** A viewer this far behind is dropped; it connects again at the present picture. */
const BACKLOG_BYTES = 4 * 1024 * 1024; // agent-default (not a user rule): 2026-12-23
const EARLY_MAX_FRAMES = 256; // agent-default (not a user rule): 2026-12-31
const EARLY_MAX_BYTES = 1024 * 1024; // agent-default (not a user rule): 2026-12-31

const AgentId = str({ min: 1, max: 100 });
const Channel = oneOf("stream", "control");
type Channel = Static<typeof Channel>;
const Where = obj({ workspace: WorkspaceId, connection: ConnectionId, agent: AgentId, channel: Channel });

/** Where a page opens one of the sockets of an agent's desktop. */
export function desktopPath(workspace: WorkspaceId, connection: ConnectionId, agent: string, channel: Channel): string {
	return `${PATH}/${[workspace, connection, agent, channel].map(encodeURIComponent).join("/")}`;
}

/** Relays a page's sockets to the Worker's, so the Worker's token stays on this machine. */
export function serveSockets(host: FacetHost<PiRoamPrincipal>): void {
	contribute(host, cloudPlugin.id("sockets"), (self) => {
		self.contribute(Http, {
			sockets: {
				[`${PATH}/:workspace/:connection/:agent/:channel`]: (socket, request, ctx) => relay(socket, request, ctx),
			},
		});
	});
}

type Viewer = Pick<WebSocketHandle, "send" | "close" | "readyState" | "OPEN" | "bufferedAmount"> & {
	on(event: "message", receive: (data: Buffer | ArrayBuffer | Buffer[], binary: boolean) => void): void;
	once(event: "close", end: () => void): void;
};
type Upstream = Pick<WebSocket, "addEventListener" | "send" | "close" | "readyState" | "binaryType">;
type Connect = (url: URL, token: string) => Upstream;

const connectToWorker: Connect = (url, token) => {
	// Node's WebSocket takes headers here; the DOM's types know only the protocols.
	const init = { headers: { authorization: `Bearer ${token}` } } as unknown as string[];
	return new WebSocket(url, init);
};

export type RelayState =
	| {
			readonly kind: "connecting";
			readonly early: (string | Uint8Array<ArrayBuffer>)[];
			earlyBytes: number;
			upstream?: Upstream;
	  }
	| { readonly kind: "open"; readonly upstream: Upstream }
	| { readonly kind: "closed" };

export async function relay(
	socket: Viewer,
	request: Pick<HttpRequest, "params">,
	ctx: Ctx,
	connect: Connect = connectToWorker,
): Promise<void> {
	let state: RelayState = { kind: "connecting", early: [], earlyBytes: 0 };
	socket.on("message", (data, binary) => {
		if (state.kind === "closed") return;
		const bytes = Array.isArray(data) ? Buffer.concat(data) : Buffer.isBuffer(data) ? data : Buffer.from(data);
		const frame = binary ? new Uint8Array(bytes) : bytes.toString("utf8");
		if (state.kind === "open") {
			if (state.upstream.readyState === WebSocket.OPEN) state.upstream.send(frame);
			return;
		}
		if (state.early.length >= EARLY_MAX_FRAMES || state.earlyBytes + bytes.byteLength > EARLY_MAX_BYTES) {
			const opened = state.upstream;
			socket.close(1013, "too far behind");
			state = { kind: "closed" };
			opened?.close();
			return;
		}
		state.early.push(frame);
		state.earlyBytes += bytes.byteLength;
	});

	const where = request.params;
	if (checkValue(Where, where) !== undefined) {
		state = { kind: "closed" };
		return socket.close(CLOSED.forbidden, "no such agent");
	}
	const { workspace, connection, agent, channel } = where as Static<typeof Where>;
	// A socket's context names its principal only broadly; this Pi's principals are PiRoamPrincipal.
	const principal = ctx.principal as PiRoamPrincipal | undefined;
	if (principal?.kind !== "person") {
		state = { kind: "closed" };
		return socket.close(CLOSED.forbidden, "forbidden");
	}
	const gives = await ctx.get(Gives, { workspace, callerKey: callerKey(principal) });
	const access = await gives.answers.watch(ctx);
	const allowed = (given: typeof access.value) => {
		const answer = Object.hasOwn(given, connection) ? given[connection] : undefined;
		return answer?.kind === ConnectionKind.name && answer.ticks.includes("use");
	};
	const end = () => {
		const prev = state;
		if (prev.kind === "closed") return;
		state = { kind: "closed" };
		void access.stop();
		gives.release();
		if (prev.kind === "open") prev.upstream.close();
		else if (prev.kind === "connecting") prev.upstream?.close();
	};
	if (!allowed(access.value) || socket.readyState !== socket.OPEN || state.kind !== "connecting") {
		end();
		return socket.close(CLOSED.forbidden, "forbidden");
	}
	socket.once("close", end);
	access.start(async (call) => {
		if (call.kind === "failed") socket.close(1012, "access unknown");
		else if (!allowed(call.value)) socket.close(CLOSED.forbidden, "forbidden");
	});

	let url: string;
	let token: string;
	try {
		const address = await ctx.get(WorkerAddress, { connection });
		({ url, token } = await address.read({}, ctx).finally(() => address.release()));
	} catch {
		socket.close(1012, "upstream unavailable");
		return;
	}
	if (socket.readyState !== socket.OPEN || state.kind !== "connecting") return;
	const target = new URL(
		`${url.replace(/^http/, "ws")}/agents/${encodeURIComponent(agent)}/desktop/${channel}?resume=1`,
	);
	let opened: Upstream;
	try {
		opened = connect(target, token);
	} catch {
		socket.close(1012, "upstream unavailable");
		return;
	}
	state.upstream = opened;
	opened.binaryType = "arraybuffer";
	opened.addEventListener("open", () => {
		if (state.kind !== "connecting" || state.upstream !== opened) {
			opened.close();
			return;
		}
		const queued = state.early;
		state = { kind: "open", upstream: opened };
		for (const frame of queued) opened.send(frame);
	});
	opened.addEventListener("message", ({ data }) => {
		if (socket.readyState !== socket.OPEN) return;
		if (socket.bufferedAmount > BACKLOG_BYTES) socket.close(1013, "too far behind");
		else socket.send(data as string | ArrayBuffer);
	});
	opened.addEventListener("close", ({ code, reason }) => {
		// 1005, 1006 and 1015 describe a close and can't be sent in one.
		socket.close(code >= 3000 ? code : 1012, reason);
		end();
	});
}
