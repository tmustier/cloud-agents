import type { AgentRow } from "./agent-row.ts";
import type { ScheduleRow } from "./schedule-label.ts";
import { isWorkerWatch } from "./watch-label.ts";

/**
 * What an agent waits for before it goes on with its task: the news on GitHub and the moments that come once and
 * are then over. A Worker it keeps an eye on and a schedule that repeats are a standing job instead, and never over.
 */
export function awaitedBy({ watches = [], schedules = [] }: Pick<AgentRow, "watches" | "schedules">): {
	readonly watches: readonly string[];
	readonly schedules: readonly ScheduleRow[];
} {
	return {
		watches: watches.filter((url) => !isWorkerWatch(url)),
		schedules: schedules.filter(({ time }) => "once" in time),
	};
}
