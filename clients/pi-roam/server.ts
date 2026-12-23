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
import { thingServer } from "@earendil-works/pi-roam/v1/server";
import { machineGone, machineStatus } from "@earendil-works/pi-roam/v1/server/environments";
import { SignIns } from "@earendil-works/pi-roam/v1/server/sign-in";
import { serveCloudRepositories } from "./cloud-repositories.ts";
import { SessionPlacement, serveCloudSessions } from "./cloud-sessions.ts";
import { apiOf, piVault, TokenRef, type TokenVault, Url } from "./connection.ts";
import { AgentRow, ApprovalRow, CloudMachine, ConnectionKind } from "./contract.ts";
import { serveAgentFeed } from "./feed.ts";
import { agentOf } from "./placements.ts";
import { cloudPlugin } from "./plugin.ts";
import { SessionList, serveSessionList } from "./session-list.ts";
import { desktopPath, serveSockets, terminalPath } from "./socket-relay.ts";
import { serveWorkerAddress } from "./worker-address.ts";
import { type FetchLike, normalUrl, type WorkerApi } from "./worker-api.ts";

type Context = Ctx<PiRoamPrincipal>;

const Snapshot = cloudPlugin.thingValue(ConnectionKind, "snapshot", {
	version: 6,
	schema: obj({ agents: arr(AgentRow), approvals: arr(ApprovalRow), refreshedAt: num(), error: str() }),
	empty: { agents: [], approvals: [], refreshedAt: 0, error: "" },
	migrate: (old: JsonValue) => ({
		approvals: [],
		...(old as { agents: AgentRow[]; approvals?: ApprovalRow[]; refreshedAt: number; error: string }),
	}),
});

const CLI_CONFIG = join(homedir(), ".config", "cloud-agents", "config.json");

/** An address for a page's socket at `path`, which only this sign-in can use, once. */
async function socketUrl(path: string, ctx: Context) {
	const principal = ctx.principal;
	if (principal?.kind !== "person" || principal.signIn === undefined) {
		throw new Error("This opens only in a signed-in browser.");
	}
	const signIns = await ctx.get(SignIns, {});
	return signIns.urlToken({ signIn: principal.signIn, path }, ctx).finally(() => signIns.release());
}

export function connectionServer(fetchImpl: FetchLike = fetch, vault: TokenVault = piVault) {
	return defineFacet((host) => {
		serveAgentFeed(host, fetchImpl, vault);
		serveWorkerAddress(host, vault);
		serveSockets(host);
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
				const url = Url.at(self, thing);
				const tokenRef = TokenRef.at(self, thing);
				const snapshot = Snapshot.at(self, thing);

				const withApi = apiOf({ thing, url: url.value, tokenRef: tokenRef.value, fetchImpl, vault });

				const refresh = async (ctx: Context) => {
					try {
						const [agents, approvals] = await withApi(ctx, (api) => Promise.all([api.agents(), api.approvals()]));
						await snapshot.update(() => ({ agents, approvals, refreshedAt: Date.now(), error: "" }), ctx);
					} catch (error) {
						const why = error instanceof Error ? error.message : String(error);
						await snapshot.update((s) => ({ ...s, error: why }), ctx);
					}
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
					return refresh(ctx);
				};

				return {
					url: () => url.value,
					hasToken: () => self.derive([tokenRef.value], ([ref]) => ref !== ""),
					error: () => self.derive([snapshot.value], ([s]) => s.error),
					agents: () => self.derive([snapshot.value], ([s]) => s.agents),
					approvals: () => self.derive([snapshot.value], ([s]) => s.approvals),
					refreshedAt: () => self.derive([snapshot.value], ([s]) => s.refreshedAt),
					refresh: (ctx) => refresh(ctx),
					session: async (args, ctx) => (await ctx.get(SessionList, { connection: thing })).open(args, ctx),
					start: async (input, ctx) => {
						const id = await withApi(ctx, (api) => api.start(input));
						await refresh(ctx);
						return id;
					},
					repositories: (_args, ctx) => withApi(ctx, (api) => api.repositories()),
					startIn: async ({ repo }, ctx) => {
						const agent = await withApi(ctx, (api) => api.startIn(repo));
						await refresh(ctx);
						return agent;
					},
					send: ({ agent, text, steer }, ctx) => change(ctx, (api) => api.send(agent, text, steer)),
					abort: ({ agent }, ctx) => change(ctx, (api) => api.abort(agent)),
					stop: ({ agent, tree }, ctx) => change(ctx, (api) => api.stop(agent, tree)),
					unwatch: ({ agent, url }, ctx) => change(ctx, (api) => api.unwatch(agent, url)),
					unschedule: ({ agent, id }, ctx) => change(ctx, (api) => api.unschedule(agent, id)),
					archive: ({ agent }, ctx) => change(ctx, (api) => api.archive(agent)),
					restore: ({ agent }, ctx) => change(ctx, (api) => api.restore(agent)),
					decide: ({ key, allow, reason }, ctx) => change(ctx, (api) => api.decide(key, allow, reason)),
					terminal: ({ workspace, agent }, ctx) => socketUrl(terminalPath(workspace, thing, agent), ctx),
					agentOf: async ({ session }, ctx) => {
						const { placement } = await ctx.get(SessionPlacement, { session });
						// Settled as the session first starts, which showing it does.
						const kept = await until(placement, (value) => value !== undefined && value.at !== "unknown", ctx);
						const here = kept.at === "cloud" && kept.connection === thing;
						return { agent: here ? agentOf(session, kept) : null };
					},
					desktop: async ({ workspace, agent, channel }, ctx) => {
						await withApi(ctx, (api) => api.startDesktop(agent));
						return socketUrl(desktopPath(workspace, thing, agent, channel), ctx);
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
