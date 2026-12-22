import type { Context, SessionId, WorkspaceId } from "@earendil-works/pi-roam/v1";
import { sessionOf } from "@earendil-works/pi-roam/v1";
import type { ModelChoice } from "@earendil-works/pi-roam/v1/harness";
import type { ProviderRows } from "@earendil-works/pi-roam/v1/providers";
import { type LocationChoice, SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { useThings, useWorkspace } from "@earendil-works/pi-roam/v1/web";
import { firstOffered, useSessionModels } from "@earendil-works/pi-roam/v1/web/providers";
import { useNearestDefaults } from "@earendil-works/pi-roam/v1/web/sessions";
import { CloudMachine } from "./contract.ts";

const NO_READ = [] as const;

export type CloudMaker = {
	readonly models: readonly ProviderRows[] | undefined;
	readonly usual: ModelChoice | null;
	readonly make:
		| ((
				of: {
					readonly name: string;
					readonly nameFromFirstMessage?: boolean;
					readonly model: ModelChoice;
					readonly location: (machine: LocationMachine) => LocationChoice;
				},
				ctx: Context,
		  ) => Promise<SessionId>)
		| undefined;
	readonly problem: string | undefined;
};

type LocationMachine = Extract<LocationChoice, { kind: "scratch" }>["machine"];

/** Makes Pi sessions that run in the cloud, in `workspace`; `make` is there once what it needs is known. */
export function useCloudMaker(workspace: WorkspaceId): CloudMaker {
	const place = useWorkspace(workspace, NO_READ);
	const machines = useThings(workspace, { kind: CloudMachine });
	const offered = useSessionModels(workspace, "new");
	const nearest = useNearestDefaults(workspace);
	const models = offered.kind === "ready" ? offered.rows : undefined;
	const defaults = nearest.kind === "ready" ? nearest.defaults : undefined;
	const machine = machines.kind === "ready" ? machines.rows[0]?.thing : undefined;
	const maker = place.kind === "ready" ? place.held.can.make : undefined;
	const problem = [place, machines, offered, nearest].flatMap((hold) =>
		hold.kind === "failed" ? [hold.error] : [],
	)[0];
	return {
		models,
		usual: defaults?.model ?? firstOffered(models),
		problem,
		make:
			maker === undefined || machine === undefined || nearest.kind !== "ready"
				? undefined
				: async ({ name, nameFromFirstMessage, model, location }, ctx) => {
						const { workspace: made } = await maker.makeWorkspace(
							{
								kind: SessionWorkspace.name,
								name,
								input: {
									model,
									// A Machine's id is its thing's.
									location: location(machine as unknown as LocationMachine),
									...(defaults?.shared === false ? { shared: false } : {}),
									...(nameFromFirstMessage === true ? { nameFromFirstMessage } : {}),
								},
							},
							ctx,
						);
						return sessionOf(made);
					},
	};
}

/** Pi's name for an agent's model, or what a new session would use: the agent keeps its own either way. */
export function choiceFor(model: string, { models, usual }: CloudMaker): ModelChoice | null {
	const id = model.slice(model.indexOf("/") + 1);
	const provider = models?.find((row) => row.models.some((info) => info.model === id));
	const info = provider?.models.find((one) => one.model === id);
	return provider === undefined || info === undefined
		? usual
		: { provider: provider.provider, model: info.model, thinking: usual?.thinking ?? "medium" };
}
