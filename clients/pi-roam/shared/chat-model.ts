import type { ShownFile } from "./agent-row.ts";
import { withoutFileList } from "./file-list.ts";
import { reactionOf } from "./reaction.ts";
import {
	IDLE,
	type Known,
	type LiveTool,
	type QueuedMessage,
	type ScriptCall,
	type StepFacts,
	type Timeline,
	type TimelineEntry,
	type TimelineFile,
	type TimelineGap,
	type TimelinePage,
	type TimelinePart,
} from "./timeline.ts";

/** All that an agent says when it was woken and has nothing to tell (`NO_REPLY` in the Worker). It shows as no answer. */
const NO_REPLY = "NO_REPLY";

type Result = Extract<TimelinePart, { type: "tool_result" }>;

/** How Pi ends the result of a tool that was running when its agent was stopped. */
const ABORTED = /\[error\] Tool \S+ was aborted\s*(?:<\/harness>)?\s*$/;

/** The result of a call its owner did not say yes to, from the Worker's `refusal` and `UNANSWERED`, with what they said on its card. */
const DECLINED =
	/^Your owner (?:wrote to you instead of deciding on this|refused this|did not approve this)(?:, so it was not run\. They said: ([\s\S]+))?/;

/** Whether a failed call's result says at its end that the agent was stopped, or that its owner didn't approve it. */
export const isStopped = (text: string): boolean => ABORTED.test(text);
export const isDeclined = (text: string): boolean => DECLINED.test(text);

/** Tools whose results the chat shows something from, and those whose arguments it does, so neither can be left out. */
export const READ_RESULTS: ReadonlySet<string> = new Set([
	"send_file",
	"ui",
	"show_map",
	"show_change",
	"ask_owner",
	"agent_start",
]);
export const READS_ARGUMENTS: ReadonlySet<string> = new Set(["send_file"]);
/** Tools whose calls the chat shows something from when a script made them. */
export const SHOWN_CALLS: ReadonlySet<string> = new Set(["agent_start"]);

/** What a script (`codemode`) says it is for: the comment it begins with, below the line of its options. */
export function scriptTitle(code: string): string | undefined {
	const first = code.split("\n").find((line) => line.trim() !== "" && !/^\s*\/\/\s*@options:/.test(line));
	const title = /^\s*(?:\/\/+|\/\*+)\s*(.*?)\s*(?:\*\/)?\s*$/.exec(first ?? "")?.[1];
	return title === undefined || title === "" ? undefined : title;
}

/** What a script gave, without the lines that say how it ended and how long it took, as its step shows both. */
export function scriptOutput(text: string): string {
	return text.replace(/^Script (?:completed|failed)\nWall time [\d.]+ seconds\nOutput:\n+/, "");
}

export type Call = {
	readonly kind: "call";
	readonly key: string;
	readonly callId: string;
	readonly name: string;
	readonly arguments: Readonly<Record<string, string>>;
	readonly status: LiveTool["status"] | "failed" | "stopped" | "declined" | "writing";
	readonly output: string;
	readonly resultEntry?: number;
	readonly patch?: string | undefined;
	readonly durationMs?: number | undefined;
	readonly startedAt?: number | undefined;
	readonly printedAt?: number | undefined;
	readonly clippedIn: readonly number[];
	/** Entries that have more of its arguments and result than came with the chat. */
	readonly briefIn?: readonly number[] | undefined;
	readonly facts?: StepFacts | undefined;
	readonly pictures?: readonly Picture[] | undefined;
	/** The calls that a script made, in order. */
	readonly calls?: readonly Call[] | undefined;
	/** A script made it, so that its result isn't in the chat. */
	readonly inScript?: boolean | undefined;
};

/** A picture in the transcript, by its entry and its place among that entry's pictures. */
export type Picture = { readonly entry: number; readonly index: number };

export type Recipient = { readonly agent: string; readonly name: string };

export type Row =
	| {
			readonly kind: "message";
			readonly key: string;
			readonly text: string;
			readonly from: string | undefined;
			/** The agent that sent it. */
			readonly agent?: string | undefined;
			readonly at: number | undefined;
			/** Its entry, and what it brought besides text. */
			readonly entry: number;
			readonly files: readonly TimelineFile[];
			readonly images: number;
			/** The emojis the agent answered it with, in place of words. */
			readonly reactions?: readonly string[] | undefined;
	  }
	| {
			readonly kind: "answer";
			readonly interim?: boolean;
			/** It was interrupted while it was written, and no line about a stop follows to say so. */
			readonly cut?: boolean;
			/** A second reader had the agent give it again, so the one that came of it stands for both. */
			readonly sentBack?: boolean;
			readonly key: string;
			readonly text: string;
			readonly writing: boolean;
			readonly at?: number | undefined;
			/** The agents it went to, when it answers them and no person. */
			readonly to?: readonly Recipient[];
	  }
	| {
			readonly kind: "thought";
			readonly key: string;
			readonly text: string;
			readonly writing: boolean;
			/** The entry and its part that have more of it than came with the chat. */
			readonly briefIn?: { readonly entry: number; readonly part: number };
	  }
	| { readonly kind: "image"; readonly key: string; readonly entry: number; readonly index: number }
	| {
			/** The model failed, `times` in a row for the same reason. */
			readonly kind: "error";
			readonly key: string;
			readonly text: string;
			readonly times: number;
			readonly from: number | undefined;
			readonly to: number | undefined;
			/** The agent went on after it. */
			readonly passed: boolean;
	  }
	| {
			readonly kind: "marker";
			readonly key: string;
			readonly mark: "summary" | "reset";
			readonly text: string;
			readonly at: number | undefined;
			/** How many tokens the model read last before it. */
			readonly from: number | undefined;
	  }
	| {
			readonly kind: "report";
			readonly key: string;
			/** The child agent's id. */
			readonly agent: string;
			readonly name: string;
			readonly failed: boolean;
			readonly text: string;
			readonly at: number | undefined;
	  }
	| {
			/** News that woke the agent, from GitHub, Cloudflare or a schedule. */
			readonly kind: "event";
			readonly key: string;
			readonly from: string;
			/** The address the news is about. */
			readonly url: string | undefined;
			readonly title: string;
			readonly more: string;
			readonly at: number | undefined;
			/** What the platform shows with it. */
			readonly files?: readonly TimelineFile[];
			/** It sent the agent back to the answer it had just given, so both belong to one turn. */
			readonly within?: boolean;
	  }
	| Call;

export type Step = Extract<Row, { kind: "thought" | "call" }>;

/** What the agent did between two things it said. */
export type Steps = { readonly kind: "steps"; readonly key: string; readonly steps: readonly Step[] };

export type StartedAgent = { readonly callId: string; readonly name: string };

/** The same thing before and after the agent's work, as two pictures or two recordings. */
export type Change = { readonly what: string; readonly before: TimelineFile; readonly after: TimelineFile };

/** What a question showed: one thing for all of it, or one for some of its options. */
export type AskedWith = {
	readonly question: string;
	readonly shows?: ShownFile | undefined;
	readonly options: readonly { readonly label: string; readonly shows: ShownFile }[];
};

/** What steps left behind to look at. It stays in view when the steps are folded away. */
export type Made = {
	readonly kind: "made";
	readonly key: string;
	readonly changes: readonly Change[];
	readonly files: readonly TimelineFile[];
	/** Pictures its tools returned. */
	readonly pictures: readonly Picture[];
	readonly agents: readonly StartedAgent[];
	readonly asked: readonly AskedWith[];
};

export type Shown = Exclude<Row, Step> | Steps | Made;

/** The work between what woke the agent and its last answer. */
export type Turn = {
	readonly kind: "turn";
	readonly key: string;
	readonly ms: number | undefined;
	readonly rows: readonly Shown[];
};

export { joinKnown, type Known } from "./timeline.ts";

export function withPage(known: Known, page: TimelinePage): Known {
	if (page.entries.length === 0 && page.earlier !== undefined) return { ...known, earlier: page.earlier };
	const first = known.entries[0]?.id ?? Number.POSITIVE_INFINITY;
	return {
		entries: [...page.entries.filter((entry) => entry.id < first), ...known.entries],
		...(page.earlier !== undefined && { earlier: page.earlier }),
		...(page.opening !== undefined && { opening: page.opening }),
		...(page.prompt !== undefined && { prompt: page.prompt }),
		...(page.beforePrompt !== undefined && { beforePrompt: page.beforePrompt }),
		...(known.gaps !== undefined && known.gaps.length > 0 && { gaps: known.gaps }),
	};
}

/** Loads turns before `known.prompt`, promoting `known.prompt` into `entries` and recording any skipped steps as a gap. */
export function withBeforePrompt(known: Known, page: TimelinePage): Known {
	const { prompt, earlier } = known;
	if (prompt === undefined) return withPage(known, page);
	const first = known.entries[0]?.id ?? Number.POSITIVE_INFINITY;
	const gap = earlier !== undefined && earlier > prompt.id ? [{ after: prompt.id, through: earlier }] : [];
	const gaps = [...gap, ...(known.gaps ?? [])];
	return withPage(
		{
			entries: prompt.id < first ? [prompt, ...known.entries] : known.entries,
			...(known.opening !== undefined && known.opening.id !== prompt.id && { opening: known.opening }),
			...(gaps.length > 0 && { gaps }),
		},
		page,
	);
}

/** Loads skipped steps inside a cut-off turn: either the top turn (no `gap`) or a promoted turn's `gap`. */
export function withStepPage(known: Known, page: TimelinePage, gap?: TimelineGap): Known {
	if (gap === undefined) {
		const { prompt, earlier, beforePrompt, opening } = known;
		if (prompt === undefined || earlier === undefined) return withPage(known, page);
		const first = known.entries[0]?.id ?? Number.POSITIVE_INFINITY;
		const added = page.entries.filter((entry) => entry.id > prompt.id && entry.id < first);
		const reached = page.earlier === undefined || page.earlier <= prompt.id;
		if (reached) {
			const nextOpening =
				beforePrompt !== undefined && opening !== undefined && opening.id <= beforePrompt ? opening : undefined;
			return {
				entries: [prompt, ...added, ...known.entries],
				...(beforePrompt !== undefined && { earlier: beforePrompt }),
				...(nextOpening !== undefined && { opening: nextOpening }),
				...(known.gaps !== undefined && known.gaps.length > 0 && { gaps: known.gaps }),
			};
		}
		return {
			entries: [...added, ...known.entries],
			earlier: page.earlier,
			...(opening !== undefined && { opening }),
			prompt,
			...(beforePrompt !== undefined && { beforePrompt }),
			...(known.gaps !== undefined && known.gaps.length > 0 && { gaps: known.gaps }),
		};
	}
	const existing = new Set(known.entries.map((entry) => entry.id));
	const added = page.entries.filter(
		(entry) => entry.id > gap.after && entry.id <= gap.through && !existing.has(entry.id),
	);
	const at = known.entries.findIndex((entry) => entry.id > gap.through);
	const entries =
		at === -1 ? [...known.entries, ...added] : [...known.entries.slice(0, at), ...added, ...known.entries.slice(at)];
	const nextThrough = page.earlier;
	const gaps = (known.gaps ?? []).flatMap((one) =>
		one.after === gap.after && one.through === gap.through
			? nextThrough === undefined || nextThrough <= gap.after
				? []
				: [{ after: one.after, through: nextThrough }]
			: [one],
	);
	const { gaps: _oldGaps, ...rest } = known;
	return {
		...rest,
		entries,
		...(gaps.length > 0 && { gaps }),
	};
}

export function trimmed(timeline: Timeline, most: number, chars: number): Timeline {
	let from = timeline.entries.length;
	let size = 0;
	while (from > 0 && timeline.entries.length - from < most) {
		size += JSON.stringify(timeline.entries[from - 1]).length;
		if (size > chars && from < timeline.entries.length) break;
		from--;
	}
	const dropped = timeline.entries[from - 1];
	return dropped === undefined
		? timeline
		: { ...timeline, entries: timeline.entries.slice(from), earlier: dropped.id };
}

export function rowsOf(
	entries: readonly TimelineEntry[],
	live: Timeline["live"],
	names: ReadonlyMap<string, string> = new Map(),
	reader?: string,
	/** Whose yes its calls wait for. */
	owner?: string,
): Row[] {
	const { rows, waiting } = committedRows(entries, names, reader, owner);
	return withLive(rows, waiting, live);
}

/** Folds history once, leaving only the turns with outstanding calls and the newest turn to draw as the answer arrives. */
export function prepareTurns(
	entries: readonly TimelineEntry[],
	names: ReadonlyMap<string, string>,
	reader?: string,
	owner?: string,
): (live: Timeline["live"], running: boolean) => (Shown | Turn)[] {
	const { rows, waiting } = committedRows(entries, names, reader, owner);
	const pending = rows.findIndex((row) => row.kind === "call" && waiting.get(row.callId) === row.key);
	const start = Math.max(
		0,
		rows.findLastIndex((row, index) => (pending < 0 || index <= pending) && wakes(row)),
	);
	const past = withTurns(withLive(rows.slice(0, start), waiting, IDLE), false);
	const current = rows.slice(start);
	return (live, running) => past.concat(withTurns(withLive([...current], waiting, live), running));
}

function committedRows(
	entries: readonly TimelineEntry[],
	names: ReadonlyMap<string, string>,
	reader: string | undefined,
	owner: string | undefined,
) {
	const results = new Map<string, { result: Result; entry: TimelineEntry }>();
	const waiting = new Map<string, string>();
	const paired = new Set<string>();
	const interim = new Set<number>();
	let assistant: number | undefined;
	for (const entry of entries) {
		if (entry.role === "user" && entry.source !== "check") assistant = undefined;
		if (entry.role === "assistant") {
			if (assistant !== undefined) interim.add(assistant);
			assistant = entry.id;
		}
		for (const [index, part] of entry.parts.entries()) {
			if (part.type === "tool_call") waiting.set(part.callId, `${entry.id}-${index}`);
			if (part.type !== "tool_result") continue;
			const call = waiting.get(part.callId);
			if (call === undefined) continue;
			results.set(call, { result: part, entry });
			waiting.delete(part.callId);
			paired.add(`${entry.id}-${index}`);
		}
	}
	const recipients = recipientsOf(entries, names);
	const people = new Set(entries.flatMap((entry) => (entry.role === "user" && isOwn(entry) ? [entry.author] : [])));
	const rows: Row[] = [];
	for (const [at, entry] of entries.entries()) {
		if (entry.role === "summary" || entry.role === "reset") {
			const before = entries.findLast((one) => one.id < entry.id && one.context !== undefined);
			rows.push({
				kind: "marker",
				key: `${entry.id}`,
				mark: entry.role,
				text: textOf(entry.parts),
				at: entry.at,
				from: before?.context,
			});
			continue;
		}
		if (entry.role === "user") {
			if (entry.source === "stopped") {
				rows.push({
					kind: "event",
					key: `${entry.id}`,
					from: "Run",
					url: undefined,
					title: entry.author === undefined ? "Stopped" : `Stopped by ${names.get(entry.author) ?? entry.author}`,
					more: "",
					at: entry.at,
				});
				continue;
			}
			const own = isOwn(entry);
			const text = own ? writtenBy(entry.author, textOf(entry.parts)) : withoutEnvelope(textOf(entry.parts));
			const report = entry.source === "child_result" ? reportOf(text) : undefined;
			if (report !== undefined) {
				rows.push({ kind: "report", key: `${entry.id}`, ...report, at: entry.at });
				continue;
			}
			if (
				entry.source === "webhook" ||
				entry.source === "schedule" ||
				entry.source === "watchdog" ||
				entry.source === "check"
			) {
				const news = newsOf(text, entry.source);
				if (entry.source === "check") {
					for (let index = rows.length - 1; index >= 0; index--) {
						const row = rows[index];
						if (row?.kind !== "answer") break;
						rows[index] = { ...row, sentBack: true };
					}
				}
				rows.push({
					kind: "event",
					key: `${entry.id}`,
					from: entry.author ?? entry.source,
					...news,
					at: entry.at,
					...(entry.files !== undefined && entry.files.length > 0 && { files: entry.files }),
					...(entry.source === "check" && { within: true }),
				});
				continue;
			}
			const agent = entry.source === "agent" ? senderOf(textOf(entry.parts)) : undefined;
			const from = names.get(agent ?? entry.author ?? "") ?? entry.author ?? (own ? undefined : entry.source);
			rows.push({
				kind: "message",
				key: `${entry.id}`,
				text,
				from:
					entry.source === "withdrawn"
						? `Withdrawn · ${from ?? ""}`
						: own && (reader === undefined ? people.size === 1 : reader === entry.author)
							? undefined
							: from,
				...(agent === undefined ? {} : { agent }),
				at: entry.at,
				entry: entry.id,
				files: entry.files ?? [],
				images: entry.parts.filter((part) => part.type === "image").length,
			});
			continue;
		}
		entry.parts.forEach((part, index) => {
			const key = `${entry.id}-${index}`;
			if (part.type === "tool_result") {
				if (!paired.has(key)) rows.push(callRow(key, part, {}, { result: part, entry }, undefined, [], []));
				const words = part.isError ? DECLINED.exec(part.text)?.[1] : undefined;
				if (words === undefined) return;
				rows.push({
					kind: "message",
					key,
					text: words,
					from: owner === undefined || owner === reader ? undefined : (names.get(owner) ?? owner),
					at: entry.at,
					entry: entry.id,
					files: [],
					images: 0,
				});
				return;
			}
			if (part.type === "tool_call") {
				const clipped = part.clipped === true ? [entry.id] : [];
				const brief = part.brief === true ? [entry.id] : [];
				rows.push(callRow(key, part, part.arguments, results.get(key), undefined, clipped, brief));
				return;
			}
			if (part.type === "image") {
				const before = entry.parts.slice(0, index).filter(({ type }) => type === "image").length;
				rows.push({ kind: "image", key, entry: entry.id, index: before });
				return;
			}
			const row = spokenRow(key, part, false);
			if (row === undefined || reacts(rows, row)) return;
			if (row.kind !== "answer") {
				const isBrief = part.type === "thinking" && part.brief === true;
				rows.push(isBrief && row.kind === "thought" ? { ...row, briefIn: { entry: entry.id, part: index } } : row);
				return;
			}
			const isFirst = entry.parts.findIndex((one) => one.type === "text" && one.text.trim() !== "") === index;
			const isLast = entry.parts.findLastIndex((one) => one.type === "text" && one.text.trim() !== "") === index;
			const to = isFirst ? recipients.get(entry.id) : undefined;
			rows.push({
				...row,
				at: entry.at,
				...(interim.has(entry.id) && { interim: true }),
				...(entry.cut === true && isLast && entries[at + 1]?.source !== "stopped" && { cut: true }),
				...(to !== undefined && { to }),
			});
		});
		if (entry.error !== undefined) {
			const text = errorText(entry.error);
			const before = rows.at(-1);
			if (before?.kind === "error" && lasting(before.text) === lasting(text)) {
				rows[rows.length - 1] = { ...before, text, times: before.times + 1, to: entry.at };
			} else {
				const key = `${entry.id}-error`;
				rows.push({ kind: "error", key, text, times: 1, from: entry.at, to: entry.at, passed: false });
			}
		}
	}
	return { rows, waiting };
}

function withLive(rows: Row[], waiting: ReadonlyMap<string, string>, live: Timeline["live"]): Row[] {
	if (live.tools.length > 0) {
		const tools = new Map(live.tools.map((tool) => [tool.callId, tool]));
		for (const [index, row] of rows.entries()) {
			if (row.kind !== "call" || waiting.get(row.callId) !== row.key) continue;
			const tool = tools.get(row.callId);
			if (tool)
				rows[index] = callRow(row.key, row, row.arguments, undefined, tool, row.clippedIn, row.briefIn ?? []);
		}
	}
	live.partial.forEach((part, index) => {
		const key = `live-${index}`;
		if (part.type === "tool_call") {
			if (!waiting.has(part.callId)) {
				rows.push({
					kind: "call",
					key,
					callId: part.callId,
					name: part.name,
					arguments: part.arguments,
					status: "writing",
					output: "",
					clippedIn: [],
				});
			}
			return;
		}
		const row = spokenRow(key, part, index === live.partial.length - 1);
		if (row !== undefined && !reacts(rows, row)) rows.push(row);
	});
	return rows.map((row, index) => (row.kind === "error" && goesOn(rows[index + 1]) ? { ...row, passed: true } : row));
}

/**
 * By entry, whom each run's last answer went to when only agents asked for it. The Worker sends that answer to each of
 * them. A run whose beginning is not among `entries` is left out: a person may have asked too.
 */
function recipientsOf(
	entries: readonly TimelineEntry[],
	names: ReadonlyMap<string, string>,
): ReadonlyMap<number, readonly Recipient[]> {
	const found = new Map<number, readonly Recipient[]>();
	let isOver = entries[0]?.role === "user";
	let isForPerson = true;
	let agents = new Map<string, string>();
	for (const entry of entries) {
		if (entry.source === "stopped") {
			isOver = true;
		} else if (entry.role === "user" && entry.source !== "withdrawn") {
			if (isOver) {
				isOver = false;
				isForPerson = false;
				agents = new Map();
			}
			const text = textOf(entry.parts);
			const sender = entry.source === "agent" ? senderOf(text) : undefined;
			if (isOwn(entry)) {
				isForPerson = true;
			} else if (sender !== undefined && !isFileNotice(entry, withoutEnvelope(text))) {
				agents.set(sender, names.get(sender) ?? entry.author ?? sender);
			}
		} else if (entry.role === "assistant") {
			isOver = entry.error === undefined && !entry.parts.some((part) => part.type === "tool_call");
			if (isOver && !isForPerson && agents.size > 0) {
				found.set(
					entry.id,
					[...agents].map(([agent, name]) => ({ agent, name })),
				);
			}
		}
	}
	return found;
}

/** What the Worker's `send_file` tells the agent it sends a file to, which waits for no answer. */
const isFileNotice = (entry: TimelineEntry, text: string): boolean =>
	(entry.files ?? []).length > 0 && text.startsWith('Sent file "');

/** A message that waits, as the row it will be once the agent takes it. */
export function queuedRow(
	message: QueuedMessage,
	names?: ReadonlyMap<string, string>,
	reader?: string,
): Row | undefined {
	const { id, text, source, author, files } = message;
	const entry: TimelineEntry = {
		id,
		role: "user",
		parts: [{ type: "text", text }],
		...(source === undefined ? {} : { source }),
		...(author === undefined ? {} : { author }),
		...(files === undefined ? {} : { files }),
	};
	const [row] = rowsOf([entry], IDLE, names, reader);
	return row === undefined ? undefined : { ...row, key: `queued-${id}` };
}

/** Puts `said` on the message it answers when it is only an emoji. News and reports take none, so there it stays an answer. */
function reacts(rows: Row[], said: Row): boolean {
	const reaction = said.kind === "answer" ? reactionOf(said.text) : undefined;
	if (reaction === undefined) return false;
	const index = rows.findLastIndex(wakes);
	const message = rows[index];
	if (message?.kind !== "message") return false;
	const { reactions = [] } = message;
	const before = rows.at(-1);
	if (before?.kind === "error") rows[rows.length - 1] = { ...before, passed: true };
	rows[index] = { ...message, reactions: [...reactions.filter((one) => one !== reaction), reaction] };
	return true;
}

/** A failure's text without the time left, which each try finds shorter. */
const lasting = (text: string): string => text.replace(/ in about \d+ \w+\.$/, "");

/** A failure's text while its retry says when it tries again. */
export const withoutTimeLeft = (text: string): string => text.replace(/ It resets in about \d+ \w+\.$/, "");

const goesOn = (next: Row | undefined): boolean =>
	next !== undefined && next.kind !== "error" && next.kind !== "marker" && !wakes(next);

/** What a provider said went wrong, without the JSON around it. */
export function errorText(text: string): string {
	const said = /"message":\s*("(?:[^"\\]|\\.)*")/.exec(text)?.[1];
	if (said === undefined) return text;
	try {
		return String(JSON.parse(said));
	} catch {
		return text;
	}
}

/**
 * `rows` with the steps between two spoken rows as one, and after them what they made; its key is the row before it, so
 * it lasts as steps join.
 */
export function withSteps(rows: readonly Row[]): Shown[] {
	const shown: Shown[] = [];
	let steps: Step[] = [];
	const close = () => {
		if (steps.length === 0) return;
		const key = `after-${shown.at(-1)?.key ?? "start"}`;
		shown.push({ kind: "steps", key, steps }, ...madeBy(steps, key));
		steps = [];
	};
	for (const row of rows) {
		if (row.kind === "call" || row.kind === "thought") {
			steps.push(row);
			continue;
		}
		close();
		shown.push(row);
		if (row.kind === "event" && row.files !== undefined) {
			const { files } = row;
			shown.push(...madeRow(row.key, { changes: [], files, pictures: [], agents: [], asked: [] }));
		}
	}
	close();
	return shown;
}

/**
 * `withSteps`, with the work between what is said to the reader folded: the last answer to each message, and what the
 * agent wrote at length before it went on. While the agent runs, its newest turn stays open.
 */
export function withTurns(rows: readonly Row[], running: boolean): (Shown | Turn)[] {
	const starts = rows.flatMap((row, index) => (index === 0 || wakes(row) ? [index] : []));
	return starts.flatMap((start, index) => {
		const turn = rows.slice(start, starts[index + 1]);
		return running && index === starts.length - 1 ? withSteps(turn) : folded(turn);
	});
}

function wakes(row: Row): boolean {
	return row.kind === "message" || row.kind === "report" || (row.kind === "event" && row.within !== true);
}

function folded(rows: readonly Row[]): (Shown | Turn)[] {
	const [first] = rows;
	const from = first !== undefined && wakes(first) ? 1 : 0;
	let to = rows.length;
	while (to > from && (rows[to - 1]?.kind === "error" || rows[to - 1]?.kind === "marker")) to--;
	const end = rows[to - 1];
	const failed = rows[to]?.kind === "error";
	const said = !failed && end?.kind === "answer" && !end.interim ? end : undefined;
	if (said !== undefined) {
		while (to > from) {
			const part = rows[to - 1];
			if (part?.kind !== "answer" || part.interim) break;
			to--;
		}
	} else if (from === 0 && !failed && end?.kind !== "answer") return withSteps(rows);
	if (from === to) return withSteps(rows);
	return [
		...withSteps(rows.slice(0, from)),
		...foldedWork(rows.slice(from, to), first, said?.at),
		...withSteps(rows.slice(to)),
	];
}

/** Notes on how the work goes are one paragraph; what has more is an answer, a draft or a report. */
const isAtLength = (row: Row): row is Extract<Row, { kind: "answer" }> =>
	row.kind === "answer" && row.sentBack !== true && /\n\s*\n/.test(row.text.trim());

/** The work after `start` as one fold, or as several around what was said at length during it. */
function foldedWork(work: readonly Row[], start: Row | undefined, ended: number | undefined): (Shown | Turn)[] {
	const at = work.findIndex(isAtLength);
	const said = work[at];
	const inFold = withSteps(said === undefined ? work : work.slice(0, at));
	const key = `turn-${start?.key}`;
	const began = start !== undefined && "at" in start ? start.at : undefined;
	const until = said !== undefined && "at" in said ? said.at : ended;
	const ms = began === undefined || until === undefined ? undefined : until - began;
	const rows = inFold.filter((row) => !lasts(row));
	return [
		...(rows.length === 0 ? [] : [{ kind: "turn" as const, key, ms, rows }]),
		...gathered(inFold.filter(lasts), key),
		...(said === undefined || said.kind !== "answer" ? [] : [said, ...foldedWork(work.slice(at + 1), said, ended)]),
	];
}

type Lasting = Made | Extract<Row, { kind: "image" }>;

const lasts = (row: Shown): row is Lasting => row.kind === "made" || row.kind === "image";

/** All that a turn made as one row, each thing once. */
function gathered(rows: readonly Lasting[], turn: string): Made[] {
	const made = rows.filter((row) => row.kind === "made");
	const spoken = rows.filter((row) => row.kind === "image");
	return madeRow(turn, {
		changes: made.flatMap(({ changes }) => changes),
		files: made.flatMap(({ files }) => files),
		pictures: [...spoken, ...made.flatMap(({ pictures }) => pictures)],
		agents: made.flatMap(({ agents }) => agents),
		asked: made.flatMap(({ asked }) => asked),
	});
}

function madeBy(steps: readonly Step[], key: string): Made[] {
	const calls = steps.filter((step) => step.kind === "call");
	return madeRow(key, {
		changes: calls.flatMap((call) => [...sentChange(call), ...shownChange(call)]),
		files: calls.flatMap(sentFile),
		pictures: calls.flatMap(({ pictures = [] }) => pictures),
		agents: calls.flatMap(startedAgent),
		asked: calls.flatMap(askedWith),
	});
}

function madeRow(key: string, things: Omit<Made, "kind" | "key">): Made[] {
	const { changes, pictures, agents } = things;
	const asked = things.asked.filter(
		({ question }, index) => things.asked.findLastIndex((one) => one.question === question) === index,
	);
	const inQuestions = new Set(asked.flatMap(filesIn).map(({ id }) => id));
	const files = things.files.filter(({ id }) => !inQuestions.has(id));
	return changes.length + files.length + pictures.length + agents.length + asked.length === 0
		? []
		: [{ kind: "made", key: `made-${key}`, changes, files, pictures, agents, asked }];
}

/** A file as the Worker's `formatSentFile` names it. */
function namedFile(text: string | undefined): TimelineFile | undefined {
	const sent = /^Uploaded file "(.*)" \((\d+) bytes, (.*)\)\. fileId=([\w-]+)(?: (\d+)×(\d+) px)?/.exec(text ?? "");
	const [, name, bytes, contentType, id, width, height] = sent ?? [];
	return name === undefined || contentType === undefined || id === undefined
		? undefined
		: {
				id,
				name,
				contentType,
				size: Number(bytes),
				...(width !== undefined && height !== undefined && { width: Number(width), height: Number(height) }),
			};
}

/** What a finished `send_file` adds for a file it showed after another, from the Worker's `formatSentBefore`. */
const SENT_BEFORE = /\nBefore it: (.*)\nShown before and after: (.*)$/;

/** The file a finished `send_file`, `ui`, or legacy `show_map` kept, unless it showed it after another. */
function sentFile(call: Call): TimelineFile[] {
	if (
		(call.name !== "send_file" && call.name !== "ui" && call.name !== "show_map") ||
		call.status !== "done" ||
		SENT_BEFORE.test(call.output)
	)
		return [];
	const file = namedFile(call.output);
	const note = call.name === "send_file" ? call.arguments.note?.trim() : undefined;
	return file === undefined ? [] : [{ ...file, ...(note && { note }) }];
}

const changeOf = (
	what: string | undefined,
	before: TimelineFile | undefined,
	after: TimelineFile | undefined,
): Change[] => (what === undefined || before === undefined || after === undefined ? [] : [{ what, before, after }]);

/** The two files that a finished `send_file` with `before` showed. */
function sentChange(call: Call): Change[] {
	if (call.name !== "send_file" || call.status !== "done") return [];
	const [, before, what] = SENT_BEFORE.exec(call.output) ?? [];
	return changeOf(what, namedFile(before), namedFile(call.output));
}

/** What a finished `show_change` showed. One release had that tool, so some transcripts hold its calls. */
function shownChange(call: Call): Change[] {
	if (call.name !== "show_change" || call.status !== "done") return [];
	const [, what, before, after] =
		/^Showing before and after: (.*)\nBefore: (.*)\nAfter: (.*)$/.exec(call.output) ?? [];
	return changeOf(what, namedFile(before), namedFile(after));
}

export const filesIn = ({ shows, options }: AskedWith): ShownFile[] => [
	...(shows === undefined ? [] : [shows]),
	...options.map((one) => one.shows),
];

/** What the questions of a finished `ask_owner` showed, from the Worker's `formatShown`. */
function askedWith(call: Call): AskedWith[] {
	if (call.name !== "ask_owner" || call.status !== "done") return [];
	return call.output.split("\n").flatMap((line) => {
		const [, json] = /^Shown: (\{.*\})$/.exec(line) ?? [];
		if (json === undefined) return [];
		try {
			const { question, shows, options } = JSON.parse(json);
			const isWhole =
				typeof question === "string" &&
				(shows === undefined || isFile(shows)) &&
				Array.isArray(options) &&
				options.every((one) => isRecord(one) && typeof one.label === "string" && isFile(one.shows));
			return isWhole ? [{ question, shows, options }] : [];
		} catch {
			return [];
		}
	});
}

function startedAgent(call: Call): StartedAgent[] {
	if (call.calls !== undefined) return call.calls.flatMap(startedAgent);
	if (call.name !== "agent_start" || call.status === "writing" || (call.status === "failed" && !isReport(call.output)))
		return [];
	const { name = "", task = "" } = call.arguments;
	return [{ callId: call.callId, name: name.trim() === "" ? task.trim().slice(0, 60) : name.trim() }];
}

export type Did = {
	readonly scripts: number;
	readonly ran: number;
	readonly read: number;
	readonly edited: number;
	readonly used: number;
	readonly failed: number;
};

const DID = new Map<string, "scripts" | "ran" | "read" | "edited">([
	["codemode", "scripts"],
	["bash", "ran"],
	["read", "read"],
	["edit", "edited"],
	["write", "edited"],
]);

export function didOf(steps: readonly Step[]): Did {
	const did = { scripts: 0, ran: 0, read: 0, edited: 0, used: 0, failed: 0 };
	for (const step of steps) {
		if (step.kind !== "call") continue;
		did[DID.get(step.name) ?? "used"]++;
		if (step.status === "failed" && step.facts?.failure !== "no matches") did.failed++;
	}
	return did;
}

export function isGoing(call: Call): boolean {
	return call.status === "running" || call.status === "pending" || call.status === "writing";
}

function isOwn(entry: TimelineEntry): boolean {
	return entry.source === undefined || entry.source === "user";
}

/** What a child's result says, from the Worker's `formatChildResultMessage`. */
function reportOf(text: string) {
	const done = /^Child agent "(.*)" \(([\w-]+)\) finished operations? [^\n]+:\n\n/.exec(text);
	if (done?.[1] !== undefined && done[2] !== undefined) {
		return { agent: done[2], name: done[1], failed: false, text: text.slice(done[0].length) };
	}
	const ended = /^Child agent "(.*)" \(([\w-]+)\) ended unanswered \((.*)\) on operation /.exec(text);
	if (ended?.[1] !== undefined && ended[2] !== undefined) {
		return { agent: ended[2], name: ended[1], failed: true, text: ended[3] ?? "" };
	}
	return undefined;
}

const isReport = (text: string): boolean => reportOf(text) !== undefined;

/** The Worker's `watchMessage` speaks to the agent. This is the same news for a person who reads along. */
function toReader(news: string): string {
	return news
		.replace(/ You are no longer watching it\.$/, "")
		.replace(
			/^No check has started on [0-9a-f]+ in (\d+) minutes, so there seem to be none to wait for\.$/,
			"No checks started within $1 minutes, so the agent stopped waiting for them.",
		);
}

/** News as its first line and the rest. Only the Worker's `watchMessage` starts with the address it is about. */
export function newsOf(text: string, source: string) {
	if (source === "schedule") {
		const failure = /^Your schedule [\w-]+ \(.+\): its script (failed|ran out of time) \(exit code -?\d+\)\./.exec(
			text,
		);
		if (failure) return { url: undefined, title: `The script ${failure[1]}`, more: text };
	}
	const [, address = "", rest = text] = /^(https:\/\/github\.com\/\S+): ([\s\S]*)$/.exec(text) ?? [];
	const isAbout = source === "webhook" && URL.canParse(address);
	const url = isAbout ? address : undefined;
	const about = isAbout ? toReader(rest) : text;
	const end = about.indexOf("\n");
	return end === -1
		? { url, title: about, more: "" }
		: { url, title: about.slice(0, end), more: about.slice(end).trim() };
}

/** The agent in the routing line that `withoutEnvelope` takes off. */
function senderOf(text: string): string | undefined {
	return /^\[source=agent author=[^\n]* requester=([\w-]+)\]\n/.exec(text)?.[1];
}

function spokenRow(key: string, part: TimelinePart, writing: boolean): Row | undefined {
	if (part.type === "text") {
		const text = part.text.trim();
		const mayBecomeNothing = writing && (NO_REPLY.startsWith(text) || reactionOf(text) !== undefined);
		const isNothing = text === "" || text === NO_REPLY || mayBecomeNothing;
		return isNothing ? undefined : { kind: "answer", key, text: part.text, writing };
	}
	if (part.type === "thinking") {
		return part.text.trim() === "" ? undefined : { kind: "thought", key, text: part.text, writing };
	}
	return undefined;
}

function scriptCall(call: ScriptCall): Call {
	const { callId, error, status, durationMs } = call;
	return {
		kind: "call",
		key: callId,
		callId,
		name: call.name,
		arguments: call.arguments,
		status: status === "failed" && error !== undefined && isDeclined(error) ? "declined" : status,
		output: error ?? "",
		durationMs,
		clippedIn: [],
		inScript: true,
		...(error !== undefined && { facts: { size: 0, failure: error.trim().split("\n", 1)[0] ?? "" } }),
	};
}

const scriptCalls = (calls: readonly ScriptCall[] | undefined) =>
	calls === undefined ? {} : { calls: calls.map(scriptCall) };

function callRow(
	key: string,
	call: { readonly callId: string; readonly name: string },
	args: Readonly<Record<string, string>>,
	done: { readonly result: Result; readonly entry: TimelineEntry } | undefined,
	live: LiveTool | undefined,
	clipped: readonly number[],
	brief: readonly number[],
): Call {
	const { callId, name } = call;
	if (done === undefined) {
		const status = live?.status ?? "failed";
		return {
			kind: "call",
			key,
			callId,
			name,
			arguments: args,
			status,
			output: live?.output ?? "",
			startedAt: live?.startedAt,
			printedAt: live?.printedAt,
			clippedIn: clipped,
			...scriptCalls(live?.calls),
			...(brief.length > 0 && { briefIn: brief }),
		};
	}
	const { result, entry } = done;
	const status = !result.isError
		? "done"
		: isStopped(result.text)
			? "stopped"
			: isDeclined(result.text)
				? "declined"
				: "failed";
	const clippedIn = clippedOf(clipped, result, entry.id, status);
	const briefIn = result.brief === true ? [...brief, entry.id] : brief;
	return {
		kind: "call",
		key,
		callId,
		name,
		arguments: args,
		status,
		output: result.text,
		resultEntry: entry.id,
		patch: result.patch,
		durationMs: result.durationMs,
		clippedIn,
		...(briefIn.length > 0 && { briefIn }),
		...(result.facts !== undefined && { facts: result.facts }),
		pictures: result.images?.map((index) => ({ entry: entry.id, index })),
		...scriptCalls(result.calls),
	};
}

/** The entries with more of what the call shows: a file's changes stand for its arguments and output. */
function clippedOf(clipped: readonly number[], result: Result, entry: number, status: Call["status"]): number[] {
	const argumentsShown = result.patch === undefined;
	const outputShown = argumentsShown || status === "failed";
	const isClipped = result.patchClipped || (outputShown && result.clipped);
	return [...(argumentsShown ? clipped : []), ...(isClipped ? [entry] : [])];
}

/** A call with what `details` have of it that didn't come with the chat. What they lack stays in `briefIn`. */
export function detailedCall(call: Call, details: ReadonlyMap<number, TimelineEntry>): Call {
	const { briefIn = [], ...rest } = call;
	let shown: Call = rest;
	let clipped = call.clippedIn;
	for (const id of briefIn) {
		for (const part of details.get(id)?.parts ?? []) {
			if (part.type === "tool_call" && part.callId === call.callId) {
				shown = { ...shown, arguments: part.arguments };
				if (part.clipped && call.patch === undefined) clipped = [...clipped, id];
			}
			if (part.type === "tool_result" && part.callId === call.callId) {
				shown = { ...shown, output: part.text, patch: part.patch, ...scriptCalls(part.calls) };
				clipped = clippedOf(clipped, part, id, call.status);
			}
		}
	}
	const missing = briefIn.filter((id) => !details.has(id));
	return { ...shown, clippedIn: clipped, ...(missing.length > 0 && { briefIn: missing }) };
}

/** Fills only committed parts of this call. Live output and newly clipped results still come from the current row. */
export function expandedCall(call: Call, full: readonly TimelineEntry[]): Call {
	if (!full.length) return call;
	let shown = call;
	for (const entry of full) {
		if (!call.clippedIn.includes(entry.id)) continue;
		for (const part of entry.parts) {
			if (part.type === "tool_call" && part.callId === call.callId) shown = { ...shown, arguments: part.arguments };
			if (part.type === "tool_result" && part.callId === call.callId)
				shown = { ...shown, output: part.text, patch: part.patch };
		}
	}
	return { ...shown, clippedIn: call.clippedIn.filter((id) => !full.some((entry) => entry.id === id)) };
}

export function gist(args: Readonly<Record<string, string>>): string {
	const best = args.command ?? args.path ?? args.file_path ?? args.url ?? args.query ?? args.task;
	const text = best ?? Object.values(args)[0] ?? "";
	return text.trim().split("\n", 1)[0] ?? "";
}

function textOf(parts: readonly TimelinePart[]): string {
	return parts
		.map((part) => (part.type === "text" || part.type === "thinking" ? part.text : part.type === "image" ? "🖼" : ""))
		.filter((text) => text !== "")
		.join("\n\n");
}

/** A person's message as they wrote it: without the line the Worker puts above one that is not its agent's owner's. */
export function writtenBy(author: string | undefined, text: string): string {
	return author !== undefined && text.startsWith(`[source=user author=${author} requester=`)
		? withoutEnvelope(text)
		: text;
}

/** A message without the routing line the Worker's `formatDeliveredMessage` puts above it for the model. */
export function withoutEnvelope(text: string): string {
	return text.replace(/^\[source=[^\n]* author=[^\n]* requester=[^\n]*\]\n\n/, "");
}

type Sent = { readonly id: unknown; readonly model?: readonly { readonly content: unknown }[] | undefined };

/** The row of a `cloud.message` entry as Pi keeps it, with the data the Worker's `Agent.deliver` gave it. */
export function sentRow({ id, model }: Sent, data: unknown): Row | undefined {
	const content = model?.[0]?.content;
	const parts: unknown[] = Array.isArray(content) ? content : [{ type: "text", text: content }];
	const text = parts
		.flatMap((part) => (isRecord(part) && typeof part.text === "string" ? [part.text] : []))
		.join("\n");
	const { source, author, files } = isRecord(data) ? data : {};
	const attachments = Array.isArray(files) ? files.filter(isFile) : [];
	const entry: TimelineEntry = {
		id: Number(id),
		role: "user",
		parts: [{ type: "text", text: attachments.length === 0 ? text : withoutFileList(text) }],
		...(typeof source === "string" ? { source } : {}),
		...(typeof author === "string" ? { author } : {}),
		files: attachments,
	};
	return rowsOf([entry], IDLE)[0];
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isFile(value: unknown): value is TimelineFile {
	return (
		isRecord(value) &&
		typeof value.id === "string" &&
		typeof value.name === "string" &&
		typeof value.contentType === "string" &&
		typeof value.size === "number"
	);
}
