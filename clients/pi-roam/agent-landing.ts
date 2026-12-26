import type { AgentLanding, AgentRow } from "./agent-row.ts";

/** How far the branches of some agents have got, in a few words. */
export type Landed = {
	readonly label: string;
	/** Nothing more is expected of any of them. */
	readonly over: boolean;
};

type Stage = AgentLanding["stage"];

const LEAST_FIRST: readonly Stage[] = ["unpushed", "pushed", "open", "merged"];
const FURTHEST_FIRST: readonly Stage[] = ["released", "merged", "closed"];

/** The branches of `agents`, each once though two of them worked on it. */
export function landingsOf(agents: readonly AgentRow[]): AgentLanding[] {
	const found = new Map<string, AgentLanding>();
	for (const landing of agents.flatMap((agent) => agent.landings ?? [])) {
		const key = `${landing.repo} ${landing.pull ?? landing.branch}`;
		if (!found.has(key)) found.set(key, landing);
	}
	return [...found.values()];
}

/** What to say of `landings`: the ones furthest from the end while some are on their way, else how they ended. */
export function landedOf(landings: readonly AgentLanding[]): Landed | undefined {
	const onTheWay = landings.filter((landing) => !landing.over);
	const over = onTheWay.length === 0;
	const among = over ? landings : onTheWay;
	const stage = (over ? FURTHEST_FIRST : LEAST_FIRST).find((one) => among.some((landing) => landing.stage === one));
	if (stage === undefined) return undefined;
	return {
		label: labelOf(
			stage,
			among.filter((landing) => landing.stage === stage),
			over,
		),
		over,
	};
}

function labelOf(stage: Stage, shown: readonly AgentLanding[], over: boolean): string {
	const [one] = shown;
	const only = shown.length === 1 ? one : undefined;
	const pull = only?.pull === undefined ? undefined : `PR ${only.pull}`;
	switch (stage) {
		case "unpushed":
			return only === undefined ? `${shown.length} branches not pushed` : "Not pushed";
		case "pushed":
			if (only === undefined) return `${shown.length} branches not merged`;
			return pull === undefined ? `On ${only.branch}, not merged` : `${pull} not on the main branch`;
		case "open":
			return pull === undefined ? `${shown.length} PRs open` : `${pull} open`;
		case "closed":
			return pull === undefined ? `${shown.length} PRs closed` : `${pull} closed`;
		case "merged": {
			const words = over ? "merged" : "merged, not released";
			return pull === undefined ? `M${words.slice(1)}` : `${pull} ${words}`;
		}
		case "released":
			return pull === undefined ? "Released" : `${pull} released`;
	}
}
