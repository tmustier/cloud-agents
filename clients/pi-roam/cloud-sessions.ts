import {
	BACKGROUND_CONTEXT,
	type Ctx,
	contribute,
	type FacetHost,
	keyed,
	method,
	obj,
	oneOf,
	type PiRoamPrincipal,
	SessionId,
	type Static,
	str,
	until,
	webSocketLink,
} from "@earendil-works/pi-roam/v1";
import { callerKey, Gives, ServerRuntime, SessionAccess, WorkerRunnerWraps } from "@earendil-works/pi-roam/v1/server";
import { MachineHosts } from "@earendil-works/pi-roam/v1/server/environments";
import { AgentKind } from "@earendil-works/pi-roam/v1/sessions";
import { cloudConnector } from "./cloud-machine.ts";
import { CloudMachine, type ConnectionId, ConnectionKind } from "./contract.ts";
import { cloudPlugin } from "./plugin.ts";
import { type Connect, Sandboxes } from "./sandboxes.ts";
import { WorkerAddress } from "./worker-address.ts";

/** Where a session's history lives, settled at its first start: moving the session to another machine can't move it. */
const Placement = obj({ at: oneOf("unknown", "here", "cloud"), connection: str() });
type Placement = Static<typeof Placement>;

const PlacementsDocument = cloudPlugin.document("placements", {
	schema: Placement,
	version: 1,
	keyed: true,
	persist: true,
	initial: (): Placement => ({ at: "unknown", connection: "" }),
	checkpointWhen: () => true,
});

const PlacementStore = cloudPlugin.local("placement-store", {
	version: 1,
	params: {},
	members: {
		sessions: keyed(Placement),
		set: method(obj({ session: SessionId, placement: Placement })),
		clear: method(obj({ session: SessionId })),
	},
});

const SessionPlacement = cloudPlugin.local("session-placement", {
	version: 1,
	params: { session: SessionId },
	members: { placement: Placement, settle: method(Placement), forget: method(obj({})) },
});

const connectToWorker: Connect = (url, token) => {
	// Node's WebSocket takes headers here; the DOM's types know only the protocols.
	const init = { headers: { authorization: `Bearer ${token}` } } as unknown as string[];
	return new WebSocket(url, init);
};

/** Runs the sessions started on the Cloud machine in their own agents on Cloudflare, instead of on this machine. */
export function serveCloudSessions(host: FacetHost<PiRoamPrincipal>, connect: Connect = connectToWorker): void {
	host.serve(PlacementStore, (_params, self) => {
		const sessions = self.document(PlacementsDocument);
		return {
			sessions,
			set: async ({ session, placement }, ctx) => {
				await sessions.change(session, (draft) => void Object.assign(draft, placement), ctx);
				return null;
			},
			clear: async ({ session }, ctx) => {
				await sessions.retire(session, ctx);
				return null;
			},
		};
	});
	host.serve(SessionPlacement, ({ session }, self) => {
		const store = self.get(PlacementStore, {});
		return {
			placement: store.sessions.at(session),
			settle: (placement, ctx) => store.set({ session, placement }, ctx),
			forget: (_args, ctx) => store.clear({ session }, ctx),
		};
	});

	contribute(host, cloudPlugin.id("machine-connector"), (self) => {
		const runtime = self.registry(ServerRuntime);
		const address = (session: string) =>
			runtime.value.host.root(async (root) => {
				// Pi Roam brands session ids and exports no parser; this one is from a path of the Cloud machine.
				const kept = await root.get(SessionPlacement, { session: session as SessionId });
				const placement = await until(kept.placement, (value) => value !== undefined, root);
				if (placement.at !== "cloud") return undefined;
				const connection = await root.get(WorkerAddress, { connection: placement.connection as ConnectionId });
				return connection.read({}, root);
			}, BACKGROUND_CONTEXT);
		self.contribute(
			MachineHosts,
			cloudConnector(() => new Sandboxes({ address, connect })),
		);
	});

	contribute(host, cloudPlugin.id("session-runner"), (self) => {
		const runtime = self.registry(ServerRuntime);
		const open = new Map<SessionId, WebSocket>();
		self.contribute(WorkerRunnerWraps, (inner) => ({
			start: async (address, context) => {
				const { session } = address.params;
				const worker = await runtime.value.host.root(async (root) => {
					const kept = await root.get(SessionPlacement, { session });
					const saved = await until(kept.placement, (value) => value !== undefined, root);
					const placement = saved.at === "unknown" ? await placementOf(root, session) : saved;
					if (placement === undefined) return undefined;
					if (saved.at === "unknown") await kept.settle(placement, root);
					if (placement.at !== "cloud") return undefined;
					const connection = await root.get(WorkerAddress, { connection: placement.connection as ConnectionId });
					return connection.read({}, root);
				}, context);
				if (worker === undefined) return inner.start(address, context);
				open.get(session)?.close();
				const path = `sessions/${encodeURIComponent(session)}/connect`;
				const socket = connect(`${worker.url.replace(/^http/, "ws")}/${path}`, worker.token);
				open.set(session, socket);
				socket.addEventListener("close", () => {
					if (open.get(session) === socket) open.delete(session);
				});
				return { link: webSocketLink(socket), refused: () => socket.close() };
			},
			stop: async (session) => {
				open.get(session)?.close();
				await inner.stop(session);
			},
			remove: async (session, context) => {
				open.get(session)?.close();
				await inner.remove(session, context);
				await runtime.value.host.root(
					async (root) => void (await (await root.get(SessionPlacement, { session })).forget({}, root)),
					context,
				);
			},
			retry: (session) => inner.retry(session),
			stored: (context) => inner.stored(context),
			state: () => inner.state(),
			pids: () => inner.pids(),
			reload: (context) => inner.reload(context),
		}));
	});
}

/** `undefined` while Pi has no agent for the session, as when it is archived: nothing to settle yet. */
async function placementOf(ctx: Ctx<PiRoamPrincipal>, session: SessionId): Promise<Placement | undefined> {
	const caller = callerKey({ kind: "worker", session });
	const access = await ctx.get(SessionAccess, { session, callerKey: caller });
	const answer = await until(access.answer, (value) => value !== undefined, ctx);
	if (answer === null) return undefined;
	const agent = await ctx.get(AgentKind.contract, { workspace: session, thing: answer.agentThing });
	const location = await until(agent.location, (value) => value !== undefined, ctx);
	if (location === null) return { at: "here", connection: "" };
	const gives = await ctx.get(Gives, { workspace: session, callerKey: caller });
	return placementAt(location.machine, await until(gives.answers, (value) => value !== undefined, ctx));
}

/** Where a session on `machine` lives, given the things its agent has (by id). */
export function placementAt(machine: string, given: Readonly<Record<string, { readonly kind: string }>>): Placement {
	if (given[machine]?.kind !== CloudMachine.name) return { at: "here", connection: "" };
	const connection = Object.entries(given).find(([, { kind }]) => kind === ConnectionKind.name)?.[0];
	if (connection === undefined) throw new Error("This Pi has no cloud-agents connection.");
	return { at: "cloud", connection };
}
