import {
	arr,
	bool,
	type Ctx,
	type FacetHost,
	keyed,
	method,
	nul,
	obj,
	oneOf,
	type PiRoamPrincipal,
	SessionId,
	type Static,
	str,
	union,
} from "@earendil-works/pi-roam/v1";
import { cloudPlugin } from "./plugin.ts";

/**
 * Where a session's history lives, settled at its first start: moving the session to another machine can't move it.
 * `agent`: the agent it shows, when that was started elsewhere and has an id of its own.
 * `archived`: whether its cloud agent was last archived or restored to follow it.
 */
export const Placement = obj({
	at: oneOf("unknown", "here", "cloud"),
	connection: str(),
	agent: str(),
	archived: bool(),
});
export type Placement = Static<typeof Placement>;

export const HERE: Placement = { at: "here", connection: "", agent: "", archived: false };

export const agentOf = (session: string, { agent }: Placement): string => (agent === "" ? session : agent);

export type ArchiveSyncDecision =
	| { readonly kind: "noop" }
	| { readonly kind: "archive"; readonly agent: string }
	| { readonly kind: "restore"; readonly agent: string };

/** Explicit Pi -> Worker archive sync transition for a placed session. */
export function decideArchiveSync(session: string, kept: Placement, piArchived: boolean): ArchiveSyncDecision {
	if (kept.at !== "cloud" || piArchived === kept.archived) return { kind: "noop" };
	const agent = agentOf(session, kept);
	return piArchived ? { kind: "archive", agent } : { kind: "restore", agent };
}

export type ListArchiveDecision = { readonly kind: "noop" } | { readonly kind: "follow"; readonly archived: boolean };

/** Explicit Worker -> Pi archive sync transition, skipping if Pi concurrently changed placement during fetch. */
export function decideListArchive(
	beforeArchived: boolean | undefined,
	nowArchived: boolean,
	workerArchived: boolean,
): ListArchiveDecision {
	if (nowArchived === workerArchived || beforeArchived !== nowArchived) return { kind: "noop" };
	return { kind: "follow", archived: workerArchived };
}

/** A session that runs in the cloud, and the agent it shows. */
export const CloudSession = obj({ session: SessionId, agent: str() });
export type CloudSession = Static<typeof CloudSession>;

const PlacementsDocument = cloudPlugin.document("placements", {
	schema: Placement,
	version: 3,
	keyed: true,
	persist: true,
	initial: (): Placement => ({ at: "unknown", connection: "", agent: "", archived: false }),
	migrate: (old) => ({ archived: false, agent: "", ...(old as Partial<Placement>) }) as Placement,
	checkpointWhen: () => true,
});

export const PlacementStore = cloudPlugin.local("placement-store", {
	version: 1,
	params: {},
	members: {
		sessions: keyed(Placement),
		cloud: method(obj({}), arr(SessionId)),
		/** The same with their agents, followed. */
		inCloud: arr(CloudSession),
		placement: method(obj({ session: SessionId }), Placement),
		/** The session showing an agent, if there is one. */
		showing: method(obj({ agent: str() }), obj({ session: union([SessionId, nul()]) })),
		set: method(obj({ session: SessionId, placement: Placement })),
		clear: method(obj({ session: SessionId })),
	},
});

export function servePlacements(host: FacetHost<PiRoamPrincipal>): void {
	host.serve(PlacementStore, (_params, self) => {
		const sessions = self.document(PlacementsDocument);
		const inCloud = self.writable<CloudSession[]>([]);
		const cloud = async (ctx: Ctx<PiRoamPrincipal>) => {
			const found: CloudSession[] = [];
			for await (const key of sessions.keys(ctx)) {
				const placement = await sessions.get(key, ctx);
				// Every key was written by `set`, as a session's id.
				if (placement?.at === "cloud") found.push({ session: key as SessionId, agent: agentOf(key, placement) });
			}
			return found;
		};
		self.onLive(async (ctx) => {
			inCloud.set(await cloud(ctx));
		});
		return {
			sessions,
			cloud: async (_args, ctx) => (await cloud(ctx)).map(({ session }) => session),
			inCloud: self.derive([inCloud], ([value]) => value),
			placement: async ({ session }, ctx) => (await sessions.get(session, ctx)) ?? HERE,
			showing: async ({ agent }, ctx) => {
				// A session's own agent has its id.
				const own = await sessions.get(agent, ctx);
				if (own?.at === "cloud" && agentOf(agent, own) === agent) return { session: agent as SessionId };
				for await (const key of sessions.keys(ctx)) {
					const kept = await sessions.get(key, ctx);
					if (kept?.at === "cloud" && agentOf(key, kept) === agent) return { session: key as SessionId };
				}
				return { session: null };
			},
			set: async ({ session, placement }, ctx) => {
				await sessions.change(session, (draft) => void Object.assign(draft, placement), ctx);
				inCloud.set(await cloud(ctx));
				return null;
			},
			clear: async ({ session }, ctx) => {
				await sessions.retire(session, ctx);
				inCloud.set(await cloud(ctx));
				return null;
			},
		};
	});
}
