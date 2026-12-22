import { type Ctx, type FacetHost, type PiRoamPrincipal, SessionId } from "@earendil-works/pi-roam/v1";
import { callerKey, Gives, Things } from "@earendil-works/pi-roam/v1/server";
import type { ConnectionId } from "./contract.ts";
import { type Placement, PlacementStore } from "./placements.ts";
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
		const things = self.get(Things, {});
		const store = self.get(PlacementStore, {});
		const placement = store.sessions.at(session);
		const { answers } = self.get(Gives, { workspace: session, callerKey: callerKey({ kind: "worker", session }) });
		// An archived session gives its agent nothing. A throw runs it again after a backoff.
		const live = self.derive([answers], ([given]) => Object.keys(given).length > 0);
		self.on(live, async (_change, ctx) => {
			const [now] = await things.archivedOf({ workspaces: [session] }, ctx);
			const kept = placement.value;
			if (now === undefined || kept.at !== "cloud" || now.archived === kept.archived) return;
			const api = await placementApi(kept, fetchImpl, ctx);
			if (now.archived) await archiveAgent(api, session);
			else await restoreAgent(api, session);
			await store.set({ session, placement: { ...kept, archived: now.archived } }, ctx);
		});
		return {};
	});
}

/** Archives `session`'s agent and those it started, stopping them first if they work. */
export async function archiveAgent(api: WorkerApi, session: SessionId): Promise<void> {
	try {
		await api.archive(session);
	} catch (error) {
		if (isRefusal(error, 404)) return;
		if (!isRefusal(error, 409)) throw error;
		await api.stop(session, true);
		await api.archive(session);
	}
}

async function restoreAgent(api: WorkerApi, session: SessionId): Promise<void> {
	try {
		await api.restore(session);
	} catch (error) {
		if (!isRefusal(error, 404)) throw error;
	}
}

/** The Worker a session is placed at. Throws while its connection isn't set up. */
export async function placementApi({ connection }: Placement, fetchImpl: FetchLike, ctx: Context) {
	const address = await ctx.get(WorkerAddress, { connection: connection as ConnectionId });
	const { url, token } = await address.read({}, ctx);
	return workerApi(fetchImpl, url, token);
}

const isRefusal = (error: unknown, status: number) => error instanceof WorkerRefusal && error.status === status;
