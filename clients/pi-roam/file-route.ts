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
import { callerKey, Gives, Http, type HttpRequest, type HttpResponse } from "@earendil-works/pi-roam/v1/server";
import { ConnectionId, ConnectionKind } from "./contract.ts";
import { cloudPlugin } from "./plugin.ts";
import { WorkerAddress } from "./worker-address.ts";
import { type FetchLike, WorkerRefusal, workerApi } from "./worker-api.ts";

const PATH = cloudPlugin.route("file");

// agent-default (not a user rule): 2026-12-30 — this server reads a sent file whole before it answers, so larger ones stay at the Worker.
const SHOWN_FILE_BYTES = 50 * 1024 * 1024;

const As = oneOf("file", "page");
type As = Static<typeof As>;
const Where = obj({
	workspace: WorkspaceId,
	connection: ConnectionId,
	agent: str({ min: 1, max: 100 }),
	file: str({ min: 1, max: 200 }),
	as: As,
});

/** Where a page loads a file an agent sent: itself, or framed as the web page a conversation shows and uses. */
export function filePath(
	workspace: WorkspaceId,
	connection: ConnectionId,
	agent: string,
	file: string,
	as: As,
): string {
	return `${PATH}/${[workspace, connection, agent, file, as].map(encodeURIComponent).join("/")}`;
}

// The Worker's own policy for a page it frames (src/live-page.ts), which keeps the page off the network and gives it an
// origin of its own. Who may frame it is this Pi's page instead of the Worker's.
const PAGE_POLICY =
	"default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; media-src data: blob:; font-src data:; base-uri 'none'; form-action 'none'; sandbox allow-scripts";

function pageHeaders(request: Pick<HttpRequest, "framer">): Readonly<Record<string, string>> {
	const policy = `${PAGE_POLICY}; frame-ancestors 'self'`;
	return request.framer === undefined
		? { "Content-Security-Policy": policy, "X-Frame-Options": "SAMEORIGIN", "Referrer-Policy": "no-referrer" }
		: { "Content-Security-Policy": `${policy} ${request.framer}`, "Referrer-Policy": "no-referrer" };
}

/** Serves the files agents sent from this Pi's own address, so the Worker's token stays on this machine. */
export function serveSentFiles(host: FacetHost<PiRoamPrincipal>, fetchImpl: FetchLike): void {
	contribute(host, cloudPlugin.id("sent-files"), (self) => {
		self.contribute(Http, {
			routes: {
				[`GET ${PATH}/:workspace/:connection/:agent/:file/:as`]: (request, ctx) =>
					sentFile(request, ctx, fetchImpl),
			},
		});
	});
}

export async function sentFile(
	request: Pick<HttpRequest, "params" | "framer">,
	ctx: Ctx,
	fetchImpl: FetchLike,
): Promise<HttpResponse> {
	const where = request.params;
	if (checkValue(Where, where) !== undefined) return { kind: "error", status: 404 };
	const { workspace, connection, agent, file, as } = where as Static<typeof Where>;
	// A route's context names its principal only broadly; this Pi's principals are PiRoamPrincipal.
	const principal = ctx.principal as PiRoamPrincipal | undefined;
	if (principal?.kind !== "person") return { kind: "error", status: 403 };
	const gives = await ctx.get(Gives, { workspace, callerKey: callerKey(principal) });
	const access = await gives.answers.watch(ctx);
	const given = Object.hasOwn(access.value, connection) ? access.value[connection] : undefined;
	void access.stop();
	gives.release();
	if (given?.kind !== ConnectionKind.name || !given.ticks.includes("use")) return { kind: "error", status: 403 };

	const address = await ctx.get(WorkerAddress, { connection });
	const { url, token } = await address.read({}, ctx).finally(() => address.release());
	try {
		const sent = await workerApi(fetchImpl, url, token).file(agent, file, {
			most: SHOWN_FILE_BYTES,
			page: as === "page",
		});
		if (as === "page") {
			return { kind: "html", body: new TextDecoder().decode(sent.bytes), headers: pageHeaders(request) };
		}
		return {
			kind: "bytes",
			mime: sent.type,
			size: sent.bytes.byteLength,
			ranges: true,
			inline: true,
			read: async (offset, length) => sent.bytes.subarray(offset, offset + length),
		};
	} catch (error) {
		if (error instanceof WorkerRefusal) return { kind: "error", status: error.status === 404 ? 404 : 502 };
		throw error;
	}
}
