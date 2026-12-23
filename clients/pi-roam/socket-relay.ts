import {
	type Ctx,
	checkValue,
	contribute,
	type FacetHost,
	obj,
	oneOf,
	opt,
	type PiRoamPrincipal,
	type Static,
	str,
	WorkspaceId,
} from "@earendil-works/pi-roam/v1";
import { callerKey, Gives, Http, type HttpRequest, type WebSocketHandle } from "@earendil-works/pi-roam/v1/server";
import { ConnectionId, ConnectionKind } from "./contract.ts";
import { cloudPlugin } from "./plugin.ts";
import { CLOSED } from "./terminal-protocol.ts";
import { WorkerAddress } from "./worker-address.ts";

const PATH = cloudPlugin.route("terminal");
const DESKTOP_PATH = cloudPlugin.route("desktop");
/** A viewer this far behind is dropped; it connects again at the present picture. */
const BACKLOG_BYTES = 4 * 1024 * 1024; // agent-default (not a user rule): 2026-12-23

const AgentId = str({ min: 1, max: 100 });
const Channel = oneOf("stream", "control");
type Channel = Static<typeof Channel>;
/** With a channel, one of the desktop's sockets; without, the terminal's. */
const Where = obj({ workspace: WorkspaceId, connection: ConnectionId, agent: AgentId, channel: opt(Channel) });

/** Where a page attaches to an agent's terminal: the whole address is in the path, which a sign-in token covers. */
export function terminalPath(workspace: WorkspaceId, connection: ConnectionId, agent: string): string {
	return `${PATH}/${[workspace, connection, agent].map(encodeURIComponent).join("/")}`;
}

/** Where a page opens one of the sockets of an agent's desktop. */
export function desktopPath(workspace: WorkspaceId, connection: ConnectionId, agent: string, channel: Channel): string {
	return `${DESKTOP_PATH}/${[workspace, connection, agent, channel].map(encodeURIComponent).join("/")}`;
}

/** Relays a page's sockets to the Worker's, so the Worker's token stays on this machine. */
export function serveSockets(host: FacetHost<PiRoamPrincipal>): void {
	contribute(host, cloudPlugin.id("sockets"), (self) => {
		self.contribute(Http, {
			sockets: {
				[`${PATH}/:workspace/:connection/:agent`]: (socket, request, ctx) => relay(socket, request, ctx),
				[`${DESKTOP_PATH}/:workspace/:connection/:agent/:channel`]: (socket, request, ctx) =>
					relay(socket, request, ctx),
			},
		});
	});
}

type Connect = (url: URL, token: string) => WebSocket;

const connectToWorker: Connect = (url, token) => {
	// Node's WebSocket takes headers here; the DOM's types know only the protocols.
	const init = { headers: { authorization: `Bearer ${token}` } } as unknown as string[];
	return new WebSocket(url, init);
};

export async function relay(
	socket: Pick<WebSocketHandle, "on" | "once" | "send" | "close" | "readyState" | "OPEN" | "bufferedAmount">,
	request: Pick<HttpRequest, "params" | "query">,
	ctx: Ctx,
	connect: Connect = connectToWorker,
): Promise<void> {
	const early: (string | Uint8Array<ArrayBuffer>)[] = [];
	let upstream: WebSocket | undefined;
	socket.on("message", (data: Buffer | ArrayBuffer | Buffer[], binary: boolean) => {
		const bytes = new Uint8Array(Buffer.concat(Array.isArray(data) ? data : [Buffer.from(data as Buffer)]));
		const frame = binary ? bytes : new TextDecoder().decode(bytes);
		if (upstream?.readyState === WebSocket.OPEN) upstream.send(frame);
		else early.push(frame);
	});

	const where = request.params;
	if (checkValue(Where, where) !== undefined) return socket.close(CLOSED.forbidden, "no such agent");
	const { workspace, connection, agent, channel } = where as Static<typeof Where>;
	// A socket's context names its principal only broadly; this Pi's principals are PiRoamPrincipal.
	const principal = ctx.principal as PiRoamPrincipal | undefined;
	if (principal?.kind !== "person") return socket.close(CLOSED.forbidden, "forbidden");
	const gives = await ctx.get(Gives, { workspace, callerKey: callerKey(principal) });
	const access = await gives.answers.watch(ctx);
	const allowed = (given: typeof access.value) => {
		const answer = Object.hasOwn(given, connection) ? given[connection] : undefined;
		return answer?.kind === ConnectionKind.name && answer.ticks.includes("use");
	};
	const end = () => {
		void access.stop();
		gives.release();
		upstream?.close();
	};
	if (!allowed(access.value) || socket.readyState !== socket.OPEN) {
		end();
		return socket.close(CLOSED.forbidden, "forbidden");
	}
	socket.once("close", end);
	access.start(async (call) => {
		if (call.kind === "failed") socket.close(1012, "access unknown");
		else if (!allowed(call.value)) socket.close(CLOSED.forbidden, "forbidden");
	});

	const address = await ctx.get(WorkerAddress, { connection });
	const { url, token } = await address.read({}, ctx).finally(() => address.release());
	if (socket.readyState !== socket.OPEN) return;
	const base = `${url.replace(/^http/, "ws")}/agents/${encodeURIComponent(agent)}`;
	const target = new URL(channel === undefined ? `${base}/terminal` : `${base}/desktop/${channel}`);
	if (channel === undefined) {
		for (const name of ["cols", "rows"]) target.searchParams.set(name, request.query.get(name) ?? "");
	}
	const opened = connect(target, token);
	upstream = opened;
	opened.binaryType = "arraybuffer";
	opened.addEventListener("open", () => {
		for (const frame of early.splice(0)) opened.send(frame);
	});
	opened.addEventListener("message", ({ data }) => {
		if (socket.readyState !== socket.OPEN) return;
		if (channel !== undefined && socket.bufferedAmount > BACKLOG_BYTES) socket.close(1013, "too far behind");
		else socket.send(data as string | ArrayBuffer);
	});
	opened.addEventListener("close", ({ code, reason }) => {
		// 1005, 1006 and 1015 describe a close and can't be sent in one.
		socket.close(code >= 3000 ? code : 1012, reason);
	});
}
