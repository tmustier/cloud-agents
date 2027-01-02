import type { AgentAsk, AgentRow } from "./agent-row.ts";
import { awaitedBy } from "./awaited.ts";
import { moment, momentFrom, runningScript, scheduleLabel } from "./schedule-label.ts";
import { isRunnerWatch, watchLabel } from "./watch-label.ts";

/**
 * Whose move it is: its owner's, the agent's own, that of something it waits for, or nobody's. `standing` agents keep
 * watch or run on a schedule without an end; `held` ones wait for their model's provider.
 */
export type Move = {
	readonly state: "needsYou" | "failed" | "working" | "held" | "waiting" | "standing" | "stopped" | "done";
	/** The state in the words every place uses for it. */
	readonly words: string;
	/** What is asked, done, waited for or came of it. */
	readonly about?: string | undefined;
};

type Moving = Pick<
	AgentRow,
	"status" | "asks" | "activity" | "needsYou" | "pendingApprovals" | "retry" | "watches" | "schedules" | "archivedAt"
>;

/** The runner or GitHub news an agent is waiting for. */
export function awaitedNews(url: string): string {
	const label = watchLabel(url);
	if (isRunnerWatch(url)) return label;
	return `${label.includes("@") ? "the checks of" : "news of"} ${label}`;
}

/** Open questions in one line: the first of them, and how many there are. */
export function asksLine(asks: readonly Pick<AgentAsk, "question">[]): string {
	const first = asks[0]?.question ?? "";
	return asks.length > 1 ? `${asks.length} questions: ${first}` : first;
}

export function moveOf(agent: Moving, timeZone?: string, now: number = Date.now()): Move {
	const { status, activity, needsYou, asks = [], retry, watches = [], schedules = [] } = agent;
	if (needsYou === "approval" || agent.pendingApprovals > 0) {
		return { state: "needsYou", words: "Needs you", about: "waiting for your approval" };
	}
	if (needsYou === "question" && asks.length > 0) {
		return { state: "needsYou", words: "Needs you", about: asksLine(asks) };
	}
	if (status === "running" || status === "waiting_approval") {
		return retry === undefined
			? { state: "working", words: "Working", about: activity }
			: { state: "held", words: "Held up", about: retry.why };
	}
	if (needsYou === "question") return { state: "needsYou", words: "Needs you", about: activity };
	if (status === "failed") return { state: "failed", words: "Failed", about: activity };
	if (status === "stopped") return { state: "stopped", words: "Stopped" };
	if (agent.archivedAt === undefined) {
		const awaited = awaitedBy(agent);
		const next = awaited.schedules.toSorted((a, b) => a.nextAt - b.nextAt)[0];
		const [news] = awaited.watches;
		if (news !== undefined) return { state: "waiting", words: "Waiting", about: `for ${awaitedNews(news)}` };
		const command = awaited.schedules.find(({ isCommand }) => isCommand);
		if (command !== undefined) return { state: "waiting", words: "Waiting", about: command.doing ?? "for a command" };
		const script = runningScript(awaited.schedules);
		if (script !== undefined) {
			const since = moment(script.startedAt, "en", timeZone);
			return { state: "waiting", words: "Waiting", about: `for its script, running since ${since}` };
		}
		if (next !== undefined) {
			return { state: "waiting", words: "Waiting", about: `until ${momentFrom(next.nextAt, now, "en", timeZone)}` };
		}
		const [watch] = watches;
		const schedule = schedules.find(({ isPaused }) => isPaused !== true) ?? schedules[0];
		if (watch !== undefined) return { state: "standing", words: "Always on", about: `watches ${watchLabel(watch)}` };
		if (schedule !== undefined) {
			const when = scheduleLabel(schedule, "en", timeZone);
			return { state: "standing", words: "Scheduled", about: schedule.isPaused === true ? "paused" : when };
		}
	}
	return { state: "done", words: "Done", about: activity };
}

/** `move` in one line, such as "Waiting for the checks of weather-app#41". */
export function moveLine({ state, words, about }: Move): string {
	if (about === undefined || about === "") return words;
	return state === "waiting" && /^(for|until) /.test(about) ? `${words} ${about}` : `${words} · ${about}`;
}
