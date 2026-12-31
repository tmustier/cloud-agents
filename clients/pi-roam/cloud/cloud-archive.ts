import {
	type Ctx,
	type FacetHost,
	type PiRoamPrincipal,
	SessionId,
	Workspace,
	withTicks,
} from "@earendil-works/pi-roam/v1";
import { callerKey, Gives, ServerRuntime, Things } from "@earendil-works/pi-roam/v1/server";
import type { ConnectionId } from "./contract.ts";
import { decideArchiveSync, type Placement, PlacementStore } from "./placements.ts";
import { cloudPlugin } from "./plugin.ts";
import { WorkerAddress } from "./worker-address.ts";
import { type FetchLike, type WorkerApi, WorkerRefusal, workerApi } from "./worker-api.ts";

type Context = Ctx<PiRoamPrincipal>;

/** While held, archives and restores a cloud session's agent as the session is archived and restored in Pi. */
export const ArchiveSync = cloudPlugin.local("archive-sync", {
	version: 1,
	params: { session: SessionId },
	members: {},
});

export function serveArchiveSync(host: FacetHost<PiRoamPrincipal>, fetchImpl: FetchLike): void {
	host.serve(ArchiveSync, ({ session }, self) => {
		const runtime = self.registry(ServerRuntime);
		const things = self.get(Things, {});
		const store = self.get(PlacementStore, {});
		const placement = store.sessions.at(session);
		const { answers } = self.get(Gives, { workspace: session, callerKey: callerKey({ kind: "worker", session }) });
		// An archived session gives its agent nothing. A throw runs it again after a backoff.
		const live = self.derive([answers], ([given]) => Object.keys(given).length > 0);
		self.on(live, async (_change, ctx) => {
			const [now] = await things.archivedOf({ workspaces: [session] }, ctx);
			const kept = placement.value;
			if (now === undefined) return;
			const decision = decideArchiveSync(session, kept, now.archived);
			if (decision.kind === "noop") return;
			const api = await placementApi(kept, fetchImpl, ctx);
			if (decision.kind === "archive") {
				try {
					await api.archive(decision.agent);
				} catch (error) {
					if (isRefusal(error, 409)) {
						await runtime.value.host.root(async (root) => {
							const pi = await root.get(Workspace, { workspace: await things.pi({}, root) });
							await withTicks(pi, "move")?.archiveWorkspace({ workspace: session, archived: false }, root);
						}, ctx);
						return;
					}
					if (!isRefusal(error, 404)) throw error;
				}
			} else await restoreAgent(api, decision.agent);
			await store.set({ session, placement: { ...kept, archived: now.archived } }, ctx);
		});
		return {};
	});
}

async function restoreAgent(api: WorkerApi, agent: string): Promise<void> {
	try {
		await api.restore(agent);
	} catch (error) {
		if (!isRefusal(error, 404)) throw error;
	}
}

/** The Worker a session is placed at. Throws while its connection isn't set up. */
export async function placementApi({ connection }: Pick<Placement, "connection">, fetchImpl: FetchLike, ctx: Context) {
	const address = await ctx.get(WorkerAddress, { connection: connection as ConnectionId });
	const { url, token } = await address.read({}, ctx);
	return workerApi(fetchImpl, url, token);
}

const isRefusal = (error: unknown, status: number) => error instanceof WorkerRefusal && error.status === status;
