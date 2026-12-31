import {
	BACKGROUND_CONTEXT,
	type Ctx,
	contribute,
	type FacetHost,
	type Host,
	method,
	obj,
	type PiRoamPrincipal,
	type Reference,
	SessionId,
	until,
	webSocketLink,
} from "@earendil-works/pi-roam/v1";
import {
	callerKey,
	Gives,
	OneThing,
	ServerRuntime,
	SessionAccess,
	WorkerRunnerWraps,
} from "@earendil-works/pi-roam/v1/server";
import { MachineHosts } from "@earendil-works/pi-roam/v1/server/environments";
import { AgentKind, ROOT_MAIN } from "@earendil-works/pi-roam/v1/sessions";
import { ArchiveSync, placementApi, serveArchiveSync } from "./cloud-archive.ts";
import { cloudConnector } from "./cloud-machine.ts";
import { folderOfAgent, HOME, repoIn } from "./cloud-paths.ts";
import { CloudMachine, type ConnectionId, ConnectionKind } from "./contract.ts";
import { agentOf, HERE, Placement, PlacementStore, servePlacements } from "./placements.ts";
import { cloudPlugin } from "./plugin.ts";
import { type Connect, Sandboxes } from "./sandboxes.ts";
import { whileSettling } from "./settling.ts";
import { WorkerAddress } from "./worker-address.ts";
import type { FetchLike } from "./worker-api.ts";

export const SessionPlacement = cloudPlugin.local("session-placement", {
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
export function serveCloudSessions(
	host: FacetHost<PiRoamPrincipal>,
	fetchImpl: FetchLike,
	connect: Connect = connectToWorker,
): void {
	servePlacements(host);
	serveArchiveSync(host, fetchImpl);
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
				const shown = await (await root.get(PlacementStore, {})).showing({ agent: session }, root);
				const kept = await root.get(SessionPlacement, { session: shown.session ?? (session as SessionId) });
				const placement = await until(kept.placement, (value) => value !== undefined, root);
				if (placement.at !== "cloud") return undefined;
				const connection = await root.get(WorkerAddress, { connection: placement.connection as ConnectionId });
				return {
					...(await connection.read({}, root)),
					agent: agentOf(shown.session ?? session, placement),
				};
			}, BACKGROUND_CONTEXT);
		self.contribute(
			MachineHosts,
			cloudConnector(
				() => new Sandboxes({ address, connect }),
				() => repositories(runtime.value.host, fetchImpl),
			),
		);
	});

	contribute(host, cloudPlugin.id("session-runner"), (self) => {
		const runtime = self.registry(ServerRuntime);
		const open = new Map<SessionId, WebSocket>();
		const store = self.get(PlacementStore, {});
		const followed = new Map<SessionId, Reference<typeof ArchiveSync>>();
		let follow = (_session: SessionId): void => {};
		self.onLive(async (ctx) => {
			follow = (session) => {
				if (!followed.has(session)) {
					followed.set(session, runtime.value.host.hold(ArchiveSync, { session }, ctx));
				}
			};
			for (const session of await store.cloud({}, ctx)) follow(session);
		});
		self.contribute(WorkerRunnerWraps, (inner) => ({
			start: async (address, context) => {
				const { session } = address.params;
				const worker = await runtime.value.host.root(async (root) => {
					const kept = await root.get(SessionPlacement, { session });
					const saved = await until(kept.placement, (value) => value !== undefined, root);
					const placement = saved.at === "unknown" ? await settled(root, session, fetchImpl) : saved;
					if (placement === undefined) return undefined;
					if (placement.at !== "cloud") return undefined;
					const connection = await root.get(WorkerAddress, { connection: placement.connection as ConnectionId });
					return { ...(await connection.read({}, root)), agent: placement.agent };
				}, context);
				if (worker === undefined) return inner.start(address, context);
				follow(session);
				open.get(session)?.close();
				const query = new URLSearchParams({ idle: String(runtime.value.workerIdleMs) });
				if (worker.agent !== "") query.set("agent", worker.agent);
				const path = `sessions/${encodeURIComponent(session)}/connect?${query}`;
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
				await runtime.value.host.root(async (root) => {
					const kept = await root.get(SessionPlacement, { session });
					await kept.forget({}, root);
				}, context);
				followed.get(session)?.release();
				followed.delete(session);
			},
			retry: (session) => inner.retry(session),
			stored: (context) => inner.stored(context),
			state: () => inner.state(),
			pids: () => inner.pids(),
			reload: (context) => inner.reload(context),
		}));
	});
}

/** The repositories last fetched, for the lists a person types into. */
type RepoCacheEntry = { readonly at: number; readonly repos: Promise<readonly string[]> };
const KNOWN_MS = 60_000; // agent-default (not a user rule): 2026-12-23

export function createRepoCache(now: () => number = Date.now, ttlMs = KNOWN_MS) {
	let known: RepoCacheEntry | undefined;
	return {
		get(load: () => Promise<readonly string[]>): Promise<readonly string[]> {
			if (known !== undefined && now() - known.at < ttlMs) return known.repos;
			const repos = load();
			const entry: RepoCacheEntry = { at: now(), repos };
			known = entry;
			repos.catch(() => {
				if (known === entry) known = undefined;
			});
			return repos;
		},
	};
}

const repoCache = createRepoCache();

function repositories(host: Host<PiRoamPrincipal>, fetchImpl: FetchLike): Promise<readonly string[]> {
	return repoCache.get(() =>
		host.root(async (root) => {
			const connection = (await root.get(OneThing, { kind: ConnectionKind.name })).thing.value as ConnectionId;
			return (await placementApi({ connection }, fetchImpl, root)).repositories();
		}, BACKGROUND_CONTEXT),
	);
}

/**
 * Settles where a session lives at its first start, giving one started on a repository, or on no folder of its own, that
 * folder. `undefined` while Pi has no agent for it, as when it is archived: nothing to settle yet.
 */
async function settled(
	ctx: Ctx<PiRoamPrincipal>,
	session: SessionId,
	fetchImpl: FetchLike,
): Promise<Placement | undefined> {
	const kept = await ctx.get(SessionPlacement, { session });
	const caller = callerKey({ kind: "worker", session });
	const access = await ctx.get(SessionAccess, { session, callerKey: caller });
	const answer = await until(access.answer, (value) => value !== undefined, ctx);
	if (answer === null) return undefined;
	const agentThing = await ctx.get(AgentKind.contract, { workspace: session, thing: answer.agentThing });
	const location = await until(agentThing.location, (value) => value !== undefined, ctx);
	const gives = await ctx.get(Gives, { workspace: session, callerKey: caller });
	const given = await until(gives.answers, (value) => value !== undefined, ctx);
	const placement = location === null ? HERE : placementAt(location, given);
	if (location === null || placement.at !== "cloud" || location.folder === `${HOME}/scratch/${session}`) {
		await kept.settle(placement, ctx);
		return placement;
	}
	const repo = repoIn(location.folder);
	const own = await whileSettling(async () => {
		const agent = repo === "" ? "" : await (await placementApi(placement, fetchImpl, ctx)).startIn(repo);
		const made = { ...placement, agent };
		await kept.settle(made, ctx);
		return made;
	});
	const { agent } = own;
	const folder = agent === "" ? `${HOME}/scratch/${session}` : folderOfAgent(agent);
	await agentThing.moveLocation?.({ conversation: ROOT_MAIN, location: { machine: location.machine, folder } }, ctx);
	return own;
}

/** Where a session at `location` lives, given the things its agent has (by id). */
export function placementAt(
	{ machine }: { readonly machine: string; readonly folder: string },
	given: Readonly<Record<string, { readonly kind: string }>>,
): Placement {
	if (given[machine]?.kind !== CloudMachine.name) return HERE;
	const connection = Object.entries(given).find(([, { kind }]) => kind === ConnectionKind.name)?.[0];
	if (connection === undefined) throw new Error("This Pi has no cloud-agents connection.");
	return { at: "cloud", connection, agent: "", archived: false };
}
