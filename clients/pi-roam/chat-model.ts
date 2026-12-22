import {
	IDLE,
	type LiveTool,
	type Timeline,
	type TimelineEntry,
	type TimelineFile,
	type TimelinePage,
	type TimelinePart,
} from "./timeline.ts";

type Result = Extract<TimelinePart, { type: "tool_result" }>;

/** How Pi ends the result of a tool that was running when its agent was stopped. */
const ABORTED = /\[error\] Tool \S+ was aborted\s*(?:<\/harness>)?\s*$/;

export type Call = {
	readonly kind: "call";
	readonly key: string;
	readonly callId: string;
	readonly name: string;
	readonly arguments: Readonly<Record<string, string>>;
	readonly status: LiveTool["status"] | "failed" | "stopped" | "writing";
	readonly output: string;
	readonly patch?: string | undefined;
	readonly durationMs?: number | undefined;
	readonly clippedIn: readonly number[];
};

export type Row =
	| {
			readonly kind: "message";
			readonly key: string;
			readonly text: string;
			readonly from: string | undefined;
			readonly at: number | undefined;
			/** Its entry, and what it brought besides text. */
			readonly entry: number;
			readonly files: readonly TimelineFile[];
			readonly images: number;
	  }
	| {
			readonly kind: "answer";
			readonly key: string;
			readonly text: string;
			readonly writing: boolean;
			readonly at?: number | undefined;
	  }
	| { readonly kind: "thought"; readonly key: string; readonly text: string; readonly writing: boolean }
	| { readonly kind: "image"; readonly key: string }
	| { readonly kind: "error"; readonly key: string; readonly text: string }
	| { readonly kind: "marker"; readonly key: string; readonly mark: "summary" | "reset"; readonly text: string }
	| {
			readonly kind: "report";
			readonly key: string;
			readonly name: string;
			readonly failed: boolean;
			readonly text: string;
	  }
	| Call;

export type Step = Extract<Row, { kind: "thought" | "call" }>;

/** What the agent did between two things it said. */
export type Steps = { readonly kind: "steps"; readonly key: string; readonly steps: readonly Step[] };

export type Known = { readonly entries: readonly TimelineEntry[]; readonly earlier?: number | undefined };

export function joinKnown(known: Known | undefined, feed: Known): Known {
	const newest = known?.entries.at(-1)?.id;
	if (known === undefined || newest === undefined || feed.earlier === undefined || newest < feed.earlier) return feed;
	const from = feed.earlier;
	const older = known.entries.filter((entry) => entry.id <= from);
	return older.length === 0 ? feed : { entries: [...older, ...feed.entries], earlier: known.earlier };
}

export function withPage(known: Known, page: TimelinePage): Known {
	const first = known.entries[0]?.id ?? Number.POSITIVE_INFINITY;
	return {
		entries: [...page.entries.filter((entry) => entry.id < first), ...known.entries],
		earlier: page.earlier,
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
): Row[] {
	const results = new Map<string, { result: Result; entry: TimelineEntry }>();
	const called = new Set<string>();
	for (const entry of entries) {
		for (const part of entry.parts) {
			if (part.type === "tool_result") results.set(part.callId, { result: part, entry });
			else if (part.type === "tool_call") called.add(part.callId);
		}
	}
	const people = new Set(entries.flatMap((entry) => (entry.role === "user" && isOwn(entry) ? [entry.author] : [])));
	const tools = new Map(live.tools.map((tool) => [tool.callId, tool]));
	const rows: Row[] = [];
	for (const entry of entries) {
		if (entry.role === "summary" || entry.role === "reset") {
			rows.push({ kind: "marker", key: `${entry.id}`, mark: entry.role, text: textOf(entry.parts) });
			continue;
		}
		if (entry.role === "user") {
			const own = isOwn(entry);
			const text = own ? textOf(entry.parts) : withoutEnvelope(textOf(entry.parts));
			const report = own ? undefined : reportOf(text);
			if (report !== undefined) {
				rows.push({ kind: "report", key: `${entry.id}`, ...report });
				continue;
			}
			const from = names.get(entry.author ?? "") ?? entry.author ?? (own ? undefined : entry.source);
			rows.push({
				kind: "message",
				key: `${entry.id}`,
				text,
				from: own && people.size === 1 ? undefined : from,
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
				if (!called.has(part.callId)) rows.push(callRow(key, part, {}, { result: part, entry }, undefined, []));
				return;
			}
			if (part.type === "tool_call") {
				const clipped = entry.clipped === true ? [entry.id] : [];
				rows.push(callRow(key, part, part.arguments, results.get(part.callId), tools.get(part.callId), clipped));
				return;
			}
			const row = spokenRow(key, part, false);
			if (row !== undefined) rows.push(row.kind === "answer" ? { ...row, at: entry.at } : row);
		});
		if (entry.error !== undefined) rows.push({ kind: "error", key: `${entry.id}-error`, text: entry.error });
	}
	live.partial.forEach((part, index) => {
		const key = `live-${index}`;
		if (part.type === "tool_call") {
			if (!called.has(part.callId)) {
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
		if (row !== undefined) rows.push(row);
	});
	return rows;
}

/** `rows` with the steps between two spoken rows as one; its key is the row before it, so it lasts as steps join. */
export function withSteps(rows: readonly Row[]): (Exclude<Row, Step> | Steps)[] {
	const shown: (Exclude<Row, Step> | Steps)[] = [];
	for (const row of rows) {
		if (row.kind !== "call" && row.kind !== "thought") {
			shown.push(row);
			continue;
		}
		const last = shown.at(-1);
		if (last?.kind === "steps") shown[shown.length - 1] = { ...last, steps: [...last.steps, row] };
		else shown.push({ kind: "steps", key: `after-${last?.key ?? "start"}`, steps: [row] });
	}
	return shown;
}

export type Did = {
	readonly ran: number;
	readonly read: number;
	readonly edited: number;
	readonly used: number;
	readonly failed: number;
};

const DID: Readonly<Record<string, "ran" | "read" | "edited">> = {
	bash: "ran",
	read: "read",
	edit: "edited",
	write: "edited",
};

export function didOf(steps: readonly Step[]): Did {
	const did = { ran: 0, read: 0, edited: 0, used: 0, failed: 0 };
	for (const step of steps) {
		if (step.kind !== "call") continue;
		did[DID[step.name] ?? "used"]++;
		if (step.status === "failed") did.failed++;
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
	const done = /^Child agent "(.*)" \([\w-]+\) finished operation \S+:\n\n/.exec(text);
	if (done?.[1] !== undefined) return { name: done[1], failed: false, text: text.slice(done[0].length) };
	const ended = /^Child agent "(.*)" \([\w-]+\) ended unanswered \((.*)\) on operation /.exec(text);
	if (ended?.[1] !== undefined) return { name: ended[1], failed: true, text: ended[2] ?? "" };
	return undefined;
}

function spokenRow(key: string, part: TimelinePart, writing: boolean): Row | undefined {
	if (part.type === "text")
		return part.text.trim() === "" ? undefined : { kind: "answer", key, text: part.text, writing };
	if (part.type === "thinking") {
		return part.text.trim() === "" ? undefined : { kind: "thought", key, text: part.text, writing };
	}
	return part.type === "image" ? { kind: "image", key } : undefined;
}

function callRow(
	key: string,
	call: { readonly callId: string; readonly name: string },
	args: Readonly<Record<string, string>>,
	done: { readonly result: Result; readonly entry: TimelineEntry } | undefined,
	live: LiveTool | undefined,
	clipped: readonly number[],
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
			clippedIn: clipped,
		};
	}
	const { result, entry } = done;
	return {
		kind: "call",
		key,
		callId,
		name,
		arguments: args,
		status: !result.isError ? "done" : ABORTED.test(result.text) ? "stopped" : "failed",
		output: result.text,
		patch: result.patch,
		durationMs: result.durationMs,
		clippedIn: entry.clipped === true ? [...clipped, entry.id] : clipped,
	};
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

/** A message without the routing line the Worker's `formatDeliveredMessage` puts above it for the model. */
export function withoutEnvelope(text: string): string {
	return text.replace(/^\[source=[^\n]* author=[^\n]* requester=[^\n]*\]\n\n/, "");
}

/** The list the Worker's `formatDeliveredMessage` puts under a message for the model. */
const FILE_LIST = "Attached files (use read_file_ref with the fileId to inspect or save to your sandbox):";

type Sent = { readonly id: unknown; readonly model?: readonly { readonly content: unknown }[] | undefined };

/** The row of a `cloud.message` entry as Pi keeps it, with the data the Worker's `Agent.deliver` gave it. */
export function sentRow({ id, model }: Sent, data: unknown): Row | undefined {
	const content = model?.[0]?.content;
	const parts: unknown[] = Array.isArray(content) ? content : [{ type: "text", text: content }];
	const text = parts
		.flatMap((part) => (isRecord(part) && typeof part.text === "string" ? [part.text] : []))
		.join("\n");
	const { source, author, files } = isRecord(data) ? data : {};
	const listed = Array.isArray(files) && files.length > 0 ? text.lastIndexOf(FILE_LIST) : -1;
	const entry: TimelineEntry = {
		id: Number(id),
		role: "user",
		parts: [{ type: "text", text: listed === -1 ? text : text.slice(0, listed).trimEnd() }],
		...(typeof source === "string" ? { source } : {}),
		...(typeof author === "string" ? { author } : {}),
		files: (Array.isArray(files) ? files : []).filter(isFile),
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
