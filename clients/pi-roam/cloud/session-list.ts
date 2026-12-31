import {
	arr,
	BACKGROUND_CONTEXT,
	type Ctx,
	contribute,
	type FacetHost,
	type FolderPath,
	method,
	obj,
	opt,
	type PiRoamPrincipal,
	type Reference,
	reportError,
	SessionId,
	sessionOf,
	str,
	until,
	Workspace,
	withAbortSignal,
	withTicks,
} from "@earendil-works/pi-roam/v1";
import type { MachineId } from "@earendil-works/pi-roam/v1/environments";
import type { ModelChoice } from "@earendil-works/pi-roam/v1/harness";
import { SessionModels } from "@earendil-works/pi-roam/v1/providers";
import { makeWorkspace, OneThing, ServerRuntime, Things } from "@earendil-works/pi-roam/v1/server";
import { SessionStart, SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { isSession } from "../shared/agent-tree.ts";
import { folderOfAgent } from "./cloud-paths.ts";
import { type AgentRow, CloudMachine, ConnectionId, ConnectionKind } from "./contract.ts";
import { pause } from "./pause.ts";
import { agentOf, decideListArchive, PlacementStore } from "./placements.ts";
import { cloudPlugin } from "./plugin.ts";
import { maySettle, settlingMark } from "./settling.ts";
import { WorkerAddress } from "./worker-address.ts";
import { type FetchLike, type WorkerList, workerApi } from "./worker-api.ts";

type Context = Ctx<PiRoamPrincipal>;

const LOOK_MS = 60_000; // agent-default (not a user rule): 2026-12-23

/**
 * The name each agent had when Pi last gave it to its session, by connection. Kept for the plugin's life, as the
 * object below lives only while something holds it.
 */
const givenNames = new Map<string, Map<string, string>>();
function namesOf(connection: string): Map<string, string> {
	const names = givenNames.get(connection) ?? new Map<string, string>();
	givenNames.set(connection, names);
	return names;
}

/** Keeps Pi's own session list equal to the agents in use, wherever they were started, archived or restored. */
export const SessionList = cloudPlugin.local("session-list", {
	version: 1,
	params: { connection: ConnectionId },
	members: {
		/** Matches the sessions to the agents. Answers the sessions whose agents work, which Pi keeps connected. */
		look: method(undefined, obj({ working: arr(SessionId) })),
		/** Makes a session for each of these agents that has none. */
		show: method(obj({ agents: arr(obj({ id: str(), name: str(), model: str() })) })),
		/** Restores an agent. Answers the session showing it, made if there is none. */
		restore: method(obj({ agent: str() }), obj({ session: SessionId })),
		/** Starts an agent on a task, with a session that shows it. */
		start: method(
			obj({ task: str(), repo: opt(str()), model: opt(str()), name: opt(str()) }),
			obj({ agent: str(), session: SessionId, operation: str() }),
		),
	},
});

export function serveSessionList(host: FacetHost<PiRoamPrincipal>, fetchImpl: FetchLike): void {
	host.serve(SessionList, ({ connection }, self) => {
		const store = self.get(PlacementStore, {});
		const things = self.get(Things, {});
		const machine = self.get(OneThing, { kind: CloudMachine.name }).thing;
		const runtime = self.registry(ServerRuntime);
		const address = self.get(WorkerAddress, { connection });
		let knownList: WorkerList | undefined;
		const names = namesOf(connection);
		let turn: Promise<unknown> = Promise.resolve();
		const inTurn = <T>(fn: () => Promise<T>): Promise<T> => {
			const run = turn.then(fn);
			turn = run.catch(() => {});
			return run;
		};

		/** Pi's name for an agent's model, or any it offers: the agent keeps its own either way, and Pi then shows it. */
		const choiceFor = async (model: string, ctx: Context): Promise<ModelChoice | null> =>
			runtime.value.host.root(async (root) => {
				const offered = await root.get(SessionModels, { workspace: await things.pi({}, root), agents: "new" });
				await until(offered.complete, (complete) => complete, root);
				const rows = (await offered.list?.({}, root)) ?? [];
				const id = model.slice(model.indexOf("/") + 1);
				const all = rows.flatMap(({ provider, models }) => models.map((info) => ({ provider, model: info.model })));
				const found = all.find((one) => one.model === id) ?? all[0];
				return found === undefined ? null : { ...found, thinking: "medium" };
			}, ctx);

		const open = async (agent: string, name: string, model: string, ctx: Context): Promise<SessionId> => {
			const known = await store.showing({ agent }, ctx);
			if (known.session !== null) return known.session;
			const { workspace } = await makeWorkspace(
				things,
				SessionWorkspace,
				{
					workspace: await things.pi({}, ctx),
					name: name.slice(0, 200),
					input: {
						model: await choiceFor(model, ctx),
						location: {
							kind: "folder",
							// Pi Roam brands machine ids and full paths and exports no parser for them.
							location: {
								machine: machine.value as string as MachineId,
								folder: folderOfAgent(agent) as FolderPath,
							},
						},
					},
					by: { kind: "person", person: await things.owner({}, ctx) },
				},
				ctx,
			);
			const session = sessionOf(workspace);
			await store.set({ session, placement: { at: "cloud", connection, agent, archived: false } }, ctx);
			names.set(agent, name);
			return session;
		};

		/** Its agent then tells Pi its model and when it last worked. */
		const wake = (session: SessionId, ctx: typeof BACKGROUND_CONTEXT) =>
			runtime.value.host
				.root(async (root) => void (await root.get(SessionStart, { session })), ctx)
				.catch((error: unknown) => reportError(`cloud-agents: ${session}: could not start`, error, ctx));

		const archive = (session: SessionId, archived: boolean, ctx: Context) =>
			runtime.value.host.root(async (root) => {
				const pi = await root.get(Workspace, { workspace: await things.pi({}, root) });
				await withTicks(pi, "move")?.archiveWorkspace({ workspace: session, archived }, root);
			}, ctx);

		/** Gives a session its agent's new name, unless someone has named the session otherwise in Pi. */
		const rename = (session: SessionId, from: string, to: string, ctx: Context) =>
			runtime.value.host.root(async (root) => {
				const own = await root.get(Workspace, { workspace: session });
				const info = await until(own.info, (value) => value !== undefined, root);
				if (info.name === from.slice(0, 200))
					await withTicks(own, "rename")?.setName({ name: to.slice(0, 200) }, root);
			}, ctx);

		/** What Pi last knew of the agents its sessions show, by the agent's id. */
		const placed = async (ctx: Context) => {
			const found = new Map<string, { readonly session: SessionId; readonly archived: boolean }>();
			for (const session of await store.cloud({}, ctx)) {
				const placement = await store.placement({ session }, ctx);
				if (placement.connection === connection) {
					found.set(agentOf(session, placement), { session, archived: placement.archived });
				}
			}
			return found;
		};

		/** Makes Pi's session as archived, or not, as the Worker says its agent is. */
		const follow = async (session: SessionId, archived: boolean, ctx: Context) => {
			// Set first, so that `ArchiveSync` finds nothing to tell the agent.
			const placement = await store.placement({ session }, ctx);
			await store.set({ session, placement: { ...placement, archived } }, ctx);
			const [state] = await things.archivedOf({ workspaces: [session] }, ctx);
			if (state === undefined || state.archived === archived) return;
			try {
				await archive(session, archived, ctx);
			} catch (error) {
				await store.set({ session, placement }, ctx);
				throw error;
			}
		};

		const restore = async (id: string, ctx: Context): Promise<SessionId> => {
			const { url, token } = await address.read({}, ctx);
			const api = workerApi(fetchImpl, url, token);
			await api.restore(id);
			const known = (await placed(ctx)).get(id);
			if (known !== undefined) {
				await follow(known.session, false, ctx);
				return known.session;
			}
			knownList = await api.readList(knownList);
			const agent = knownList.agents.find((one) => one.id === id);
			if (agent === undefined) throw new Error("There is no such agent.");
			return open(agent.id, agent.name, agent.model, ctx);
		};

		const start = async (of: Parameters<ReturnType<typeof workerApi>["start"]>[0], ctx: Context) => {
			const { url, token } = await address.read({}, ctx);
			const { agent, name, model, operation } = await workerApi(fetchImpl, url, token).start(of);
			const session = await open(agent, name, model, ctx);
			void wake(session, BACKGROUND_CONTEXT);
			return { agent, session, operation };
		};

		const show = async (agents: readonly Pick<AgentRow, "id" | "name" | "model">[], ctx: Context) => {
			const known = await placed(ctx);
			for (const agent of agents) {
				if (known.has(agent.id)) continue;
				try {
					void wake(await open(agent.id, agent.name, agent.model, ctx), BACKGROUND_CONTEXT);
				} catch (error) {
					if (ctx.abortSignal?.aborted) throw error;
					reportError(`cloud-agents: could not show ${agent.id}`, error, ctx);
				}
			}
			return null;
		};

		const look = async (ctx: Context) => {
			const settling = settlingMark();
			const before = await placed(ctx);
			const { url, token } = await address.read({}, ctx);
			const earlier = new Map(knownList?.agents.map((agent) => [agent.id, agent]));
			knownList = await workerApi(fetchImpl, url, token).readList(knownList);
			const { agents } = knownList;
			const now = await placed(ctx);
			const working: SessionId[] = [];
			for (const agent of agents) {
				try {
					const known = now.get(agent.id);
					const archived = agent.archivedAt !== undefined;
					if (known === undefined) {
						if (!isSession(agent) || maySettle(settling)) continue;
						await wake(await open(agent.id, agent.name, agent.model, ctx), ctx);
						continue;
					}
					const archiveDecision = decideListArchive(before.get(agent.id)?.archived, known.archived, archived);
					if (archiveDecision.kind === "follow") {
						await follow(known.session, archiveDecision.archived, ctx);
					}
					if (archived) continue;
					const was = earlier.get(agent.id);
					const named = names.get(agent.id) ?? was?.name;
					names.set(agent.id, agent.name);
					if (named !== undefined && named !== agent.name) await rename(known.session, named, agent.name, ctx);
					if (isWorking(agent)) working.push(known.session);
					else if ((was?.updatedAt ?? agent.updatedAt) < agent.updatedAt) {
						void wake(known.session, BACKGROUND_CONTEXT);
					}
				} catch (error) {
					if (ctx.abortSignal?.aborted) throw error;
					reportError(`cloud-agents: could not match ${agent.id}`, error, ctx);
				}
			}
			return { working };
		};

		return {
			look: (ctx) => inTurn(() => look(ctx)),
			show: ({ agents }, ctx) => inTurn(() => show(agents, ctx)),
			restore: ({ agent }, ctx) => inTurn(async () => ({ session: await restore(agent, ctx) })),
			start: (of, ctx) => inTurn(() => start(of, ctx)),
		};
	});

	contribute(host, cloudPlugin.id("session-list-looks"), (self) => {
		const connection = self.get(OneThing, { kind: ConnectionKind.name }).thing;
		const ended = new AbortController();
		const lifetime = withAbortSignal(ended.signal, BACKGROUND_CONTEXT);
		const held = new Map<SessionId, Reference<typeof SessionStart>>();
		/** Holds the sessions of agents at work, so that Pi shows their work as it happens, and lets the others go. */
		const keep = (working: readonly SessionId[]) => {
			const wanted = new Set(working);
			for (const [session, reference] of held) {
				if (wanted.has(session)) continue;
				reference.release();
				held.delete(session);
			}
			for (const session of wanted) {
				const reference = held.get(session);
				if (reference === undefined)
					held.set(session, runtime.value.host.hold(SessionStart, { session }, lifetime));
				else if (reference.state.value.kind === "failed") reference.retry();
			}
		};
		const run = async () => {
			while (!ended.signal.aborted) {
				await pause(LOOK_MS, ended.signal);
				if (ended.signal.aborted || connection.value === "") continue;
				await runtime.value.host
					.root(async (ctx) => {
						const thing = connection.value as ConnectionId;
						const list = await ctx.get(SessionList, { connection: thing });
						keep((await list.look(ctx)).working);
						// The connection's own read is what raises Pi's requests, also while no page asks for the lists.
						const things = await ctx.get(Things, {});
						const kept = await ctx.get(ConnectionKind.contract, { workspace: await things.pi({}, ctx), thing });
						await kept.refresh?.(ctx);
					}, lifetime)
					.catch((error: unknown) => {
						if (!ended.signal.aborted)
							reportError("cloud-agents: could not match Pi's sessions to the agents", error);
					});
			}
		};
		const runtime = self.registry(ServerRuntime);
		self.open(
			async () => {
				run().catch((error) => reportError("cloud-agents: the session list", error));
				return null;
			},
			() => {
				ended.abort();
				keep([]);
			},
		);
	});
}

/** Whether an agent is at work, waiting for a yes to a call included. */
function isWorking(agent: AgentRow): boolean {
	return agent.status === "running" || agent.status === "waiting_approval" || agent.pendingApprovals > 0;
}
