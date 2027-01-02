/** What an agent does later or repeatedly, as the Worker lists it. */
export type ScheduleRow = {
	readonly id: string;
	/** What it is for, in its agent's words. */
	readonly name?: string | undefined;
	readonly time:
		| { readonly everyMinutes: number }
		/** `days` are weekdays, 0 for Sunday. */
		| { readonly at: string; readonly timeZone: string; readonly days?: number[] | undefined }
		| { readonly once: number };
	readonly message: string;
	readonly script?: string | undefined;
	readonly nextAt: number;
	/** Set while a run is in progress. */
	readonly startedAt?: number | undefined;
	/** How long its script may take. */
	readonly maxMinutes?: number | undefined;
	readonly last?: { readonly at: number; readonly result: string; readonly why?: string | undefined } | undefined;
	/** How often it ran, and how many of those runs had something for the agent. */
	readonly runs?: { readonly all: number; readonly woke: number } | undefined;
	readonly isPaused?: boolean | undefined;
	/** Whether it is a command that the agent left running and that wakes it at its end, at the latest at `nextAt`. */
	readonly isCommand?: boolean | undefined;
	/** What the command does, in the agent's words. */
	readonly doing?: string | undefined;
};

const WORDS = {
	en: {
		every: "Every",
		at: "at",
		weekdays: "Weekdays",
		daily: "Daily",
		units: ["min", "h", "d"],
		single: ["Every minute", "Every hour", "Every day"],
	},
	de: {
		every: "Alle",
		at: "um",
		weekdays: "Werktags",
		daily: "Täglich",
		units: ["Min.", "Std.", "T."],
		single: ["Jede Minute", "Jede Stunde", "Jeden Tag"],
	},
} as const;

/** What a schedule's last run came to, in words. */
export const RESULTS: Readonly<Record<keyof typeof WORDS, Readonly<Record<string, string>>>> = {
	en: {
		woke: "woke the agent",
		quiet: "nothing to report",
		failed: "the script failed",
		skipped: "skipped, the agent was still busy",
	},
	de: {
		woke: "hat den Agenten geweckt",
		quiet: "nichts zu melden",
		failed: "das Skript schlug fehl",
		skipped: "ausgelassen, der Agent war noch beschäftigt",
	},
};

const WEEKDAYS = "1,2,3,4,5";
// A Sunday.
const SUNDAY = Date.UTC(2026, 0, 4);
const DAY_MS = 24 * 60 * 60_000;

const weekdays = new Map<string, Intl.DateTimeFormat>();

function weekdayIn(language: string): Intl.DateTimeFormat {
	let name = weekdays.get(language);
	if (name === undefined) {
		name = new Intl.DateTimeFormat(language, { weekday: "short", timeZone: "UTC" });
		weekdays.set(language, name);
	}
	return name;
}

/** When it is due, short enough for a chip; the place only where its clock isn't the reader's. */
export function scheduleLabel(
	{ time }: Pick<ScheduleRow, "time">,
	language: keyof typeof WORDS,
	reader?: string,
): string {
	const words = WORDS[language];
	if ("once" in time) return moment(time.once, language, reader);
	if ("everyMinutes" in time) {
		const { everyMinutes: minutes } = time;
		const [count, unit] =
			minutes % 1440 === 0 ? [minutes / 1440, 2] : minutes % 60 === 0 ? [minutes / 60, 1] : [minutes, 0];
		if (count === 1) return words.single[unit as 0 | 1 | 2];
		return `${words.every} ${count} ${words.units[unit as 0 | 1 | 2]}`;
	}
	const { at, days, timeZone } = time;
	const name = weekdayIn(language);
	const when =
		days === undefined || days.length === 7
			? words.daily
			: days.join() === WEEKDAYS
				? words.weekdays
				: days.map((day) => name.format(SUNDAY + day * DAY_MS)).join(", ");
	const place =
		timeZone === (reader ?? new Intl.DateTimeFormat().resolvedOptions().timeZone)
			? ""
			: ` (${timeZone.split("/").at(-1)?.replaceAll("_", " ")})`;
	return `${when} ${words.at} ${at}${place}`;
}

let clock: { language: string; timeZone: string | undefined; format: Intl.DateTimeFormat } | undefined;

/** A day and time on the reader's clock. Safari puts a word between the two, as in "30 Dec at 17:27". */
export function moment(at: number, language: string, timeZone?: string): string {
	if (clock?.language !== language || clock.timeZone !== timeZone) {
		const format = new Intl.DateTimeFormat(language === "en" ? "en-GB" : language, {
			weekday: "short",
			day: "numeric",
			month: "short",
			hour: "2-digit",
			minute: "2-digit",
			timeZone,
		});
		clock = { language, timeZone, format };
	}
	return clock.format.format(at).replace(/ (?:at|um) /, ", ");
}

let day: { language: string; timeZone: string | undefined; format: Intl.DateTimeFormat } | undefined;

const NEAR = {
	en: (time: string, isToday: boolean) => `${time} ${isToday ? "today" : "tomorrow"}`,
	de: (time: string, isToday: boolean) => `${isToday ? "heute" : "morgen"} ${time}`,
};

/** `moment`, but "19:41 today" or "09:00 tomorrow" on the reader's clock where it is that near to `now`. */
export function momentFrom(at: number, now: number, language: keyof typeof WORDS, timeZone?: string): string {
	if (day?.language !== language || day.timeZone !== timeZone) {
		day = { language, timeZone, format: new Intl.DateTimeFormat("en-GB", { dateStyle: "short", timeZone }) };
	}
	const date = day.format.format(at);
	const isToday = date === day.format.format(now);
	if (!isToday && date !== day.format.format(now + DAY_MS)) return moment(at, language, timeZone);
	const time = new Intl.DateTimeFormat(language === "en" ? "en-GB" : language, {
		hour: "2-digit",
		minute: "2-digit",
		timeZone,
	}).format(at);
	return NEAR[language](time, isToday);
}

// agent-default (not a user rule): 2026-12-27 — a run this long overdue did not happen. A script has its own time on top.
const LATE_MS = 30 * 60_000;
const DAY_MINUTES = 24 * 60;

/** Whether a helper set a job for work of its own: it gave it no name, and it runs once or many times a day. */
export function isOwnCheck(
	agent: { readonly parentId?: string | undefined },
	{ name, time, isCommand }: Pick<ScheduleRow, "name" | "time" | "isCommand">,
): boolean {
	return (
		isCommand === true ||
		(name === undefined &&
			agent.parentId !== undefined &&
			("once" in time || ("everyMinutes" in time && time.everyMinutes < DAY_MINUTES)))
	);
}

// agent-default (not a user rule): 2026-12-28 — an unnamed job that runs this often, and for less than a day so far, is an agent's own check.
const OFTEN_MINUTES = 60;
// agent-default (not a user rule): 2026-12-29 — how soon a thread that looks again by itself is still at work, not scheduled; its owner agreed to an hour.
const SOON_MS = 3_600_000;

/** Whether a job is an agent looking in on work it is in the middle of, so that its thread is still at work. */
export function isOwnWork(
	{ updatedAt }: { readonly updatedAt: number },
	{ name, time, runs, nextAt, isPaused, isCommand }: ScheduleRow,
): boolean {
	if (isCommand === true) return true;
	if ("once" in time) return nextAt - updatedAt <= SOON_MS;
	return (
		name === undefined &&
		isPaused !== true &&
		"everyMinutes" in time &&
		time.everyMinutes < OFTEN_MINUTES &&
		(runs?.all ?? 0) * time.everyMinutes < DAY_MINUTES
	);
}

/** Whether a run that was due has not come to anything: no result was kept, long after it should have one. */
export function isMissed(row: ScheduleRow, now: number): boolean {
	return now >= missedAt(row);
}

/** The first millisecond when the schedule is reported as missed. */
export function missedAt({ nextAt, startedAt, maxMinutes = 0, isPaused }: ScheduleRow): number {
	if (isPaused === true) return Infinity;
	const from = startedAt === undefined ? nextAt : Math.max(nextAt, startedAt);
	return from + LATE_MS + maxMinutes * 60_000 + 1;
}

/** The time alone on the day it is, with the day on any other. */
export function clockOf(at: number, now: number, timeZone?: string): string {
	const when = moment(at, "en", timeZone);
	const [day, time] = when.split(", ").slice(-2);
	return moment(now, "en", timeZone).includes(`${day},`) && time !== undefined ? time : when;
}

/** The script of a schedule that is running now, the one that began first. A command left running is not one. */
export function runningScript(
	rows: readonly ScheduleRow[],
): (ScheduleRow & { readonly startedAt: number }) | undefined {
	return rows
		.flatMap((row) =>
			row.startedAt === undefined || row.script === undefined || row.isCommand === true
				? []
				: [{ ...row, startedAt: row.startedAt }],
		)
		.toSorted((a, b) => a.startedAt - b.startedAt)[0];
}

/** What became of the last run, or that one was missed; undefined while there is nothing to say of it. */
export function receiptOf(row: ScheduleRow, now: number, timeZone?: string): string | undefined {
	const { last, nextAt } = row;
	if (isMissed(row, now)) return `missed the run of ${clockOf(nextAt, now, timeZone)}`;
	if (last === undefined) return undefined;
	const at = clockOf(last.at, now, timeZone);
	if (last.result === "quiet") return `nothing new at ${at}`;
	if (last.result === "failed") return `the script failed at ${at}`;
	return last.result === "woke" ? `woke the agent at ${at}` : `skipped at ${at}, as the agent was still busy`;
}

/** Whether one of an agent's schedules missed its last run or has a script that fails. */
export function isOff(rows: readonly ScheduleRow[], now: number): boolean {
	return rows.some((row) => isMissed(row, now) || (row.isPaused !== true && row.last?.result === "failed"));
}

/** The run of an agent's schedules that a list tells of: one that went wrong, else the last. */
export function toldRun(rows: readonly ScheduleRow[], now: number): ScheduleRow | undefined {
	const latest = rows.toSorted((a, b) => (b.last?.at ?? 0) - (a.last?.at ?? 0));
	return latest.find((row) => isOff([row], now)) ?? latest[0];
}

/** What a list, which shows when, says of that run; undefined when what the agent last said tells more. */
export function runWords(row: ScheduleRow, now: number, timeZone?: string): string | undefined {
	if (isMissed(row, now)) return receiptOf(row, now, timeZone);
	if (row.last?.result === "quiet") return "nothing new";
	return row.last?.result === "failed" ? "the script failed" : undefined;
}
