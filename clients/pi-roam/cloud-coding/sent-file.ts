/** What `send_file` answers about a file it kept, read from its result's words. */
export type SentFile = {
	readonly id: string;
	readonly name: string;
	readonly contentType: string;
	readonly size: number;
};

// The Worker's `formatSentFile` and `formatSentBefore` (src/protocol.ts) write these lines.
const SENT = /"((?:[^"\\]|\\.)*)" \((\d+) bytes, ([^)]+)\)\. fileId=([\w-]+)/g;

/** The files a `send_file` result names: what was sent, then what it was like before, if that was sent too. */
export function sentFiles(output: string): SentFile[] {
	return [...output.matchAll(SENT)].map(([, name = "", size, contentType = "", id = ""]) => ({
		id,
		name,
		contentType: contentType.trim(),
		size: Number(size),
	}));
}

/** How a conversation shows a file of this type: itself, or only its name. */
export function showsAs({ contentType }: Pick<SentFile, "contentType">): "picture" | "video" | "page" | "name" {
	const type = contentType.toLowerCase().split(";")[0]?.trim() ?? "";
	if (type.startsWith("image/")) return "picture";
	if (type.startsWith("video/")) return "video";
	return type === "text/html" ? "page" : "name";
}
