export type PatchRow = {
	readonly kind: "hunk" | "note" | "same" | "add" | "remove";
	readonly text: string;
	/** Its line number in the file before and after. */
	readonly old?: number;
	readonly new?: number;
	/** Its place in the text of each side. */
	readonly oldIndex?: number;
	readonly newIndex?: number;
};

export type ParsedPatch = { readonly rows: readonly PatchRow[]; readonly old: string; readonly new: string };

const HUNK = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@(.*)$/;

/** The rows of unified diff hunks, and the lines of each side as one text to color. */
export function parsePatch(patch: string): ParsedPatch {
	const rows: PatchRow[] = [];
	const old: string[] = [];
	const added: string[] = [];
	let oldLine = 0;
	let newLine = 0;
	for (const line of patch.split("\n")) {
		const hunk = HUNK.exec(line);
		const text = line.slice(1);
		if (hunk !== null) {
			oldLine = Number(hunk[1]);
			newLine = Number(hunk[2]);
			rows.push({ kind: "hunk", text: hunk[3]?.trim() ?? "" });
		} else if (line.startsWith("-")) {
			rows.push({ kind: "remove", text, old: oldLine++, oldIndex: old.length });
			old.push(text);
		} else if (line.startsWith("+")) {
			rows.push({ kind: "add", text, new: newLine++, newIndex: added.length });
			added.push(text);
		} else if (line.startsWith("\\")) {
			rows.push({ kind: "note", text });
		} else {
			rows.push({
				kind: "same",
				text,
				old: oldLine++,
				new: newLine++,
				oldIndex: old.length,
				newIndex: added.length,
			});
			old.push(text);
			added.push(text);
		}
	}
	return { rows, old: old.join("\n"), new: added.join("\n") };
}

/** The lines of one side that rows `from` to `to` (not included) show. */
export function sideRange(
	rows: readonly PatchRow[],
	side: "oldIndex" | "newIndex",
	shown: { readonly from: number; readonly to: number } | undefined,
): { from: number; to: number } | undefined {
	if (shown === undefined) return undefined;
	const indexes = rows.slice(shown.from, shown.to).flatMap((row) => row[side] ?? []);
	const first = indexes[0];
	const last = indexes.at(-1);
	return first === undefined || last === undefined ? { from: 0, to: 0 } : { from: first, to: last + 1 };
}
