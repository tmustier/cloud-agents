import type { LiveTool, Timeline, TimelineEntry, TimelinePage, TimelinePart } from "./timeline.ts";

type Result = Extract<TimelinePart, { type: "tool_result" }>;

export type Call = {
	readonly kind: "call";
	readonly key: string;
	readonly callId: string;
	readonly name: string;
	readonly arguments: Readonly<Record<string, string>>;
	readonly status: LiveTool["status"] | "failed" | "writing";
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
	  }
	| { readonly kind: "answer"; readonly key: string; readonly text: string; readonly writing: boolean }
	| { readonly kind: "thought"; readonly key: string; readonly text: string; readonly writing: boolean }
	| { readonly kind: "image"; readonly key: string }
	| { readonly kind: "error"; readonly key: string; readonly text: string }
	| { readonly kind: "marker"; readonly key: string; readonly mark: "summary" | "reset"; readonly text: string }
	| Call;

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
	const tools = new Map(live.tools.map((tool) => [tool.callId, tool]));
	const rows: Row[] = [];
	for (const entry of entries) {
		if (entry.role === "summary" || entry.role === "reset") {
			rows.push({ kind: "marker", key: `${entry.id}`, mark: entry.role, text: textOf(entry.parts) });
			continue;
		}
		if (entry.role === "user") {
			const own = entry.source === undefined || entry.source === "user";
			rows.push({
				kind: "message",
				key: `${entry.id}`,
				text: own ? textOf(entry.parts) : withoutEnvelope(textOf(entry.parts)),
				from: names.get(entry.author ?? "") ?? entry.author ?? (own ? undefined : entry.source),
				at: entry.at,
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
			if (row !== undefined) rows.push(row);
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
		status: result.isError ? "failed" : "done",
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
