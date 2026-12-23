/** What an agent does later or repeatedly, as the Worker lists it. */
export type ScheduleRow = {
	readonly id: string;
	readonly time:
		| { readonly everyMinutes: number }
		/** `days` are weekdays, 0 for Sunday. */
		| { readonly at: string; readonly timeZone: string; readonly days?: number[] | undefined }
		| { readonly once: number };
	readonly message: string;
	readonly script?: string | undefined;
	readonly nextAt: number;
	readonly last?: { readonly at: number; readonly result: string } | undefined;
};

const WORDS = {
	en: { every: "Every", at: "at", weekdays: "Weekdays", daily: "Daily", units: ["min", "h", "d"] },
	de: { every: "Alle", at: "um", weekdays: "Werktags", daily: "Täglich", units: ["Min.", "Std.", "T."] },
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

/** When it is due, short enough for a chip; the place only where its clock isn't the reader's. */
export function scheduleLabel(
	{ time }: Pick<ScheduleRow, "time">,
	language: keyof typeof WORDS,
	reader = Intl.DateTimeFormat().resolvedOptions().timeZone,
): string {
	const words = WORDS[language];
	if ("once" in time) return moment(time.once, language, reader);
	if ("everyMinutes" in time) {
		const { everyMinutes: minutes } = time;
		const [count, unit] =
			minutes % 1440 === 0 ? [minutes / 1440, 2] : minutes % 60 === 0 ? [minutes / 60, 1] : [minutes, 0];
		return `${words.every} ${count} ${words.units[unit as 0 | 1 | 2]}`;
	}
	const { at, days, timeZone } = time;
	const name = new Intl.DateTimeFormat(language, { weekday: "short", timeZone: "UTC" });
	const when =
		days === undefined || days.length === 7
			? words.daily
			: days.join() === WEEKDAYS
				? words.weekdays
				: days.map((day) => name.format(SUNDAY + day * DAY_MS)).join(", ");
	const place = timeZone === reader ? "" : ` (${timeZone.split("/").at(-1)?.replaceAll("_", " ")})`;
	return `${when} ${words.at} ${at}${place}`;
}

/** A day and time on the reader's clock. */
export function moment(
	at: number,
	language: string,
	timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone,
): string {
	return new Intl.DateTimeFormat(language === "en" ? "en-GB" : language, {
		weekday: "short",
		day: "numeric",
		month: "short",
		hour: "2-digit",
		minute: "2-digit",
		timeZone,
	}).format(at);
}
