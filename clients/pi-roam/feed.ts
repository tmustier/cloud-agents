import {
	type Admission,
	type Admit,
	allow,
	BACKGROUND_CONTEXT,
	constant,
	deny,
	type FacetHost,
	int,
	method,
	nul,
	obj,
	type PiRoamPrincipal,
	reportError,
	type Static,
	str,
	union,
	withAbortSignal,
} from "@earendil-works/pi-roam/v1";
import { callerKey, Gives, ServerRuntime } from "@earendil-works/pi-roam/v1/server";
import { trimmed } from "./chat-model.ts";
import { apiOf, TokenRef, type TokenVault, Url } from "./connection.ts";
import { AgentChanges, AgentFeed, AgentTimeline, ConnectionId, ConnectionKind, Entry, EntryPage } from "./contract.ts";
import { cloudPlugin } from "./plugin.ts";
import { applyTimelineEvent, readTimelineEvents, type Timeline } from "./timeline.ts";
import type { FetchLike } from "./worker-api.ts";

const PUBLISH_MS = 80; // agent-default (not a user rule): 2026-12-21
const SILENT_MS = 45_000; // agent-default (not a user rule): 2026-12-21
const RETRY_MS = 1_000; // agent-default (not a user rule): 2026-12-21
const RETRY_MAX_MS = 30_000; // agent-default (not a user rule): 2026-12-21

const MOST_ENTRIES = 100; // agent-default (not a user rule): 2026-12-21
const MOST_CHARS = 400_000; // agent-default (not a user rule): 2026-12-21

const AgentStream = cloudPlugin.local("agent-stream", {
	version: 1,
	params: { connection: ConnectionId, agent: str() },
	members: {
		timeline: union([AgentTimeline, nul()]),
		problem: str(),
		earlier: method(obj({ through: int() }), EntryPage),
		entry: method(obj({ id: int() }), Entry),
		changes: method(obj({}), AgentChanges),
	},
});

export function serveAgentFeed(host: FacetHost<PiRoamPrincipal>, fetchImpl: FetchLike, vault: TokenVault): void {
	host.serve(AgentStream, ({ connection, agent }, self) => {
		const url = Url.at(self, connection).value;
		const tokenRef = TokenRef.at(self, connection).value;
		const withApi = apiOf({ thing: connection, url, tokenRef, fetchImpl, vault });
		const runtime = self.registry(ServerRuntime);
		const timeline = self.writable<Static<typeof AgentTimeline> | null>(null);
		const problem = self.writable("");
		const ended = new AbortController();
		let current: Timeline | undefined;
		let connected: AbortController | undefined;
		let due: ReturnType<typeof setTimeout> | undefined;

		const publish = () => {
			if (due !== undefined) clearTimeout(due);
			due = undefined;
			if (ended.signal.aborted || current === undefined) return;
			timeline.set({ ...current, entries: [...current.entries] });
		};

		const follow = async (onEvent: () => void) => {
			const attempt = new AbortController();
			connected = attempt;
			const signal = AbortSignal.any([ended.signal, attempt.signal]);
			let silent: ReturnType<typeof setTimeout> | undefined;
			const heard = () => {
				if (silent !== undefined) clearTimeout(silent);
				silent = setTimeout(() => attempt.abort(new Error("The Worker went silent")), SILENT_MS);
			};
			heard();
			try {
				const body = await runtime.value.host.root(
					(ctx) => withApi(ctx, (api) => api.stream(agent, signal)),
					withAbortSignal(signal, BACKGROUND_CONTEXT),
				);
				const watched = body.pipeThrough(
					new TransformStream<Uint8Array, Uint8Array>({
						transform(chunk, controller) {
							heard();
							controller.enqueue(chunk);
						},
					}),
				);
				for await (const event of readTimelineEvents(watched)) {
					const next = applyTimelineEvent(current, event);
					current =
						next === undefined || next.entries === current?.entries
							? next
							: trimmed(next, MOST_ENTRIES, MOST_CHARS);
					onEvent();
					if (problem.value !== "") problem.set("");
					if (event.type === "snapshot") publish();
					else due ??= setTimeout(publish, PUBLISH_MS);
				}
			} finally {
				if (silent !== undefined) clearTimeout(silent);
			}
		};

		const run = async () => {
			let wait = RETRY_MS;
			while (!ended.signal.aborted) {
				try {
					await follow(() => {
						wait = RETRY_MS;
					});
				} catch (error) {
					if (ended.signal.aborted) return;
					problem.set(error instanceof Error ? error.message : String(error));
				}
				await pause(wait, ended.signal);
				wait = Math.min(wait * 2, RETRY_MAX_MS);
			}
		};

		self.open(
			async () => {
				run().catch((error) => reportError("cloud: an agent's stream", error));
				return null;
			},
			() => {
				ended.abort();
				if (due !== undefined) clearTimeout(due);
			},
		);
		let first = true;
		self.on(url, () => {
			if (!first) {
				current = undefined;
				connected?.abort(new Error("The Worker's address changed"));
			}
			first = false;
		});

		return {
			timeline: self.derive([timeline], ([value]) => value),
			problem: self.derive([problem], ([value]) => value),
			earlier: async ({ through }, ctx) => withApi(ctx, (api) => api.entries(agent, through)),
			entry: async ({ id }, ctx) => withApi(ctx, (api) => api.entry(agent, id)),
			changes: async (_args, ctx) => withApi(ctx, (api) => api.changes(agent)),
		};
	});

	host.serve(
		AgentFeed,
		({ connection, agent }, _principal, _admitted, self) => {
			const stream = self.get(AgentStream, { connection, agent });
			return {
				timeline: stream.timeline,
				problem: stream.problem,
				earlier: (args, ctx) => stream.earlier(args, ctx),
				entry: (args, ctx) => stream.entry(args, ctx),
				changes: (args, ctx) => stream.changes(args, ctx),
			};
		},
		{ admit: reader },
	);
}

const OPEN: Admission<Record<string, never>> = allow({});
const CLOSED: Admission<never> = deny("cloud: no Read on this connection here");

const reader: Admit<typeof AgentFeed, PiRoamPrincipal> = ({ workspace, connection }, principal, self) => {
	if (principal.kind === "server") return constant(OPEN);
	const { answers } = self.get(Gives, { workspace, callerKey: callerKey(principal) });
	return self.derive([answers], ([given]) => {
		const answer = Object.hasOwn(given, connection) ? given[connection] : undefined;
		return answer?.kind === ConnectionKind.name && answer.ticks.includes("read") ? OPEN : CLOSED;
	});
};

function pause(ms: number, signal: AbortSignal): Promise<void> {
	return new Promise((resolve) => {
		const done = () => {
			clearTimeout(timer);
			signal.removeEventListener("abort", done);
			resolve();
		};
		const timer = setTimeout(done, ms);
		signal.addEventListener("abort", done);
	});
}
