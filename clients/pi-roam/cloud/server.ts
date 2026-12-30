import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import {
	arr,
	type Ctx,
	defineFacet,
	type JsonValue,
	num,
	obj,
	type PiRoamPrincipal,
	str,
	until,
} from "@earendil-works/pi-roam/v1";
import { serveRequestTypes, Things, thingServer } from "@earendil-works/pi-roam/v1/server";
import { machineGone, machineStatus } from "@earendil-works/pi-roam/v1/server/environments";
import { SignIns } from "@earendil-works/pi-roam/v1/server/sign-in";
import { isSession } from "../shared/agent-tree.ts";
import { serveCloudRepositories } from "./cloud-repositories.ts";
import { followWaits } from "./cloud-requests.ts";
import { SessionPlacement, serveCloudSessions } from "./cloud-sessions.ts";
import { apiOf, piVault, TokenRef, type TokenVault, Url } from "./connection.ts";
import { AgentRow, ApprovalRow, CloudMachine, ConnectionKind } from "./contract.ts";
import { filePath, serveSentFiles } from "./file-route.ts";
import { agentOf, PlacementStore } from "./placements.ts";
import { cloudPlugin } from "./plugin.ts";
import { ApprovalRequest, QuestionRequest } from "./requests.ts";
import { SessionList, serveSessionList } from "./session-list.ts";
import { maySettle, settlingMark } from "./settling.ts";
import { desktopPath, serveSockets } from "./socket-relay.ts";
import { serveWorkerAddress } from "./worker-address.ts";
import { type FetchLike, normalUrl, type WorkerApi, type WorkerList } from "./worker-api.ts";

type Context = Ctx<PiRoamPrincipal>;

type Kept = { agents: AgentRow[]; approvals: ApprovalRow[]; refreshedAt: number; error: string };

/** The first version whose approvals say which call asked. */
const CALLS_NAMED = 7;

const Snapshot = cloudPlugin.thingValue(ConnectionKind, "snapshot", {
	version: 9,
	schema: obj({ agents: arr(AgentRow), approvals: arr(ApprovalRow), refreshedAt: num(), error: str() }),
	empty: { agents: [], approvals: [], refreshedAt: 0, error: "" },
	migrate: (old: JsonValue, from: number): Kept =>
		from < CALLS_NAMED ? { ...(old as Kept), approvals: [] } : (old as Kept),
});

const CLI_CONFIG = join(homedir(), ".config", "cloud-agents", "config.json");

/** An address at `path` that only this sign-in can use: once, or for as long as `lasts` says. */
async function signedUrl(path: string, ctx: Context, lasts?: "hour") {
	const principal = ctx.principal;
	if (principal?.kind !== "person" || principal.signIn === undefined) {
		throw new Error("This opens only in a signed-in browser.");
	}
	const signIns = await ctx.get(SignIns, {});
	return signIns
		.urlToken({ signIn: principal.signIn, path, ...(lasts === undefined ? {} : { lasts }) }, ctx)
		.finally(() => signIns.release());
}

export function connectionServer(fetchImpl: FetchLike = fetch, vault: TokenVault = piVault) {
	return defineFacet((host, self) => {
		serveRequestTypes(self, [QuestionRequest, ApprovalRequest]);
		serveWorkerAddress(host, vault);
		serveSockets(host);
		serveSentFiles(host, fetchImpl);
		serveCloudSessions(host, fetchImpl);
		serveSessionList(host, fetchImpl);
		serveCloudRepositories(host);
		thingServer(host, CloudMachine, {
			implement: ({ thing, self }) => ({ status: machineStatus(self, thing) }),
			deleted: machineGone,
		});
		thingServer(host, ConnectionKind, {
			values: [Url, TokenRef, Snapshot],
			implement: ({ thing, self }) => {
				const placements = self.get(PlacementStore, {});
				const url = Url.at(self, thing);
				const tokenRef = TokenRef.at(self, thing);
				const snapshot = Snapshot.at(self, thing);
				const refreshedAt = self.writable(0);
				let latest = 0;
				let known: WorkerList | undefined;

				const withApi = apiOf({ thing, url: url.value, tokenRef: tokenRef.value, fetchImpl, vault });
				const waits = followWaits({
					things: self.get(Things, {}),
					sessions: () => placements.inCloud.value ?? [],
					withApi,
				});

				const askedFor = new Set<string>();
				/**
				 * Has a session made at once for an agent started outside Pi, which the next look would make a minute on.
				 * `settling` is from before the list was read.
				 */
				const showNew = async ({ agents }: WorkerList, settling: ReturnType<typeof settlingMark>, ctx: Context) => {
					const shown = new Set((placements.inCloud.value ?? []).map(({ agent }) => agent));
					const unseen = agents.filter(
						(agent) => isSession(agent) && !shown.has(agent.id) && !askedFor.has(agent.id),
					);
					if (unseen.length === 0 || maySettle(settling)) return;
					for (const { id } of unseen) askedFor.add(id);
					const list = await ctx.get(SessionList, { connection: thing });
					await list.show({ agents: unseen.map(({ id, name, model }) => ({ id, name, model })) }, ctx);
				};

				const read = async (ctx: Context, keepError = false, afterTelling = false): Promise<AgentRow[]> => {
					const request = ++latest;
					const before = known;
					const settling = settlingMark();
					try {
						const next = await withApi(ctx, (api) => api.readList(before));
						if (request === latest) {
							const at = Date.now();
							if (
								next.agents !== before?.agents ||
								next.approvals !== before?.approvals ||
								snapshot.value.value.error !== ""
							) {
								await snapshot.update(
									() => ({ agents: next.agents, approvals: next.approvals, refreshedAt: at, error: "" }),
									ctx,
								);
							}
							if (request === latest) {
								known = next;
								refreshedAt.set(at);
								await showNew(next, settling, ctx);
								const { told } = await waits.sync(next, ctx);
								// What Pi's people answered is no longer open at the Worker: its lists are read once more.
								if (told && !afterTelling) return await read(ctx, keepError, true);
							}
						}
						return next.agents;
					} catch (error) {
						if (!keepError) throw error;
						const why = error instanceof Error ? error.message : String(error);
						if (request === latest && snapshot.value.value.error !== why)
							await snapshot.update((s) => ({ ...s, error: why }), ctx);
						return [];
					}
				};
				const refresh = async (ctx: Context) => {
					await read(ctx, true);
					return null;
				};

				const change = async (ctx: Context, fn: (api: WorkerApi) => Promise<unknown>) => {
					await withApi(ctx, fn);
					await refresh(ctx);
					return null;
				};

				const configure = async (args: { url: string; token: string }, ctx: Context) => {
					const address = normalUrl(args.url);
					const value = new TextEncoder().encode(args.token.trim());
					try {
						const old = tokenRef.value.value;
						if (old === "") {
							const token = await vault.put(thing, value, ctx);
							await tokenRef.update(() => token, ctx);
						} else {
							await vault.replace(thing, old, value, ctx);
						}
					} finally {
						value.fill(0);
					}
					await url.update(() => address, ctx);
					known = undefined;
					return refresh(ctx);
				};

				return {
					url: () => url.value,
					hasToken: () => self.derive([tokenRef.value], ([ref]) => ref !== ""),
					error: () => self.derive([snapshot.value], ([s]) => s.error),
					agents: () => self.derive([snapshot.value], ([s]) => s.agents),
					approvals: () => self.derive([snapshot.value], ([s]) => s.approvals),
					refreshedAt: () => self.derive([snapshot.value, refreshedAt], ([s, at]) => Math.max(s.refreshedAt, at)),
					sessions: () => self.derive([placements.inCloud], ([value]) => value),
					refresh: (ctx) => refresh(ctx),
					list: async (_args, ctx) => ({ agents: await read(ctx) }),
					start: async (of, ctx) => {
						const list = await ctx.get(SessionList, { connection: thing });
						const started = await list.start(of, ctx);
						await refresh(ctx);
						return started;
					},
					answer: async ({ agent, answers }, ctx) => {
						const operation = await withApi(ctx, (api) => api.answer(agent, answers));
						await refresh(ctx);
						return { operation };
					},
					skip: ({ agent, ids }, ctx) => change(ctx, (api) => api.skip(agent, ids)),
					fileUrl: ({ workspace, agent, id, as }, ctx) =>
						signedUrl(filePath(workspace, thing, agent, id, as ?? "file"), ctx, "hour"),
					send: async ({ agent, text, steer }, ctx) => {
						const operation = await withApi(ctx, (api) => api.send(agent, { text, steer: steer === true }));
						await refresh(ctx);
						return { operation };
					},
					wait: ({ agent, operation }, ctx) => withApi(ctx, (api) => api.wait(agent, operation)),
					abort: ({ agent }, ctx) => change(ctx, (api) => api.abort(agent)),
					stop: ({ agent, tree }, ctx) => change(ctx, (api) => api.stop(agent, tree === true)),
					seen: ({ agent, through }, ctx) => change(ctx, (api) => api.seen(agent, through)),
					restore: async ({ agent }, ctx) => {
						const list = await ctx.get(SessionList, { connection: thing });
						const shown = await list.restore({ agent }, ctx);
						await refresh(ctx);
						return shown;
					},
					unwatch: ({ agent, url }, ctx) => change(ctx, (api) => api.unwatch(agent, url)),
					unschedule: ({ agent, id }, ctx) => change(ctx, (api) => api.unschedule(agent, id)),
					decide: (decision, ctx) => change(ctx, (api) => api.decide(decision)),
					agentOf: async ({ session }, ctx) => {
						const { placement } = await ctx.get(SessionPlacement, { session });
						// Settled as the session first starts, which showing it does.
						const kept = await until(placement, (value) => value !== undefined && value.at !== "unknown", ctx);
						const here = kept.at === "cloud" && kept.connection === thing;
						return { agent: here ? agentOf(session, kept) : null };
					},
					desktop: async ({ workspace, agent, channel, wake }, ctx) => {
						if (wake !== false) await withApi(ctx, (api) => api.startDesktop(agent));
						return signedUrl(desktopPath(workspace, thing, agent, channel), ctx);
					},
					configure: (args, ctx) => configure(args, ctx),
					importFromCli: async (ctx) => {
						const config = JSON.parse(await readFile(CLI_CONFIG, "utf8")) as { url?: unknown; token?: unknown };
						if (typeof config.url !== "string" || typeof config.token !== "string") {
							throw new Error(`${CLI_CONFIG} has no url and token`);
						}
						return configure({ url: config.url, token: config.token }, ctx);
					},
				};
			},
		});
	});
}

export default connectionServer();
