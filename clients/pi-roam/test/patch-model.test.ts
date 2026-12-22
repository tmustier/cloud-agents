import assert from "node:assert/strict";
import { it } from "node:test";
import { screenRoute } from "../contract.ts";
import { parsePatch, sideRange } from "../patch-model.ts";

const PATCH =
	"@@ -3,3 +3,3 @@ function a() {\n x\n---old\n+++new\n y\n\\ No newline at end of file\n@@ -20 +20,2 @@\n z\n+w";

it("numbers a patch's lines on both sides and keeps lines that look like file headers", () => {
	const { rows, old, new: added } = parsePatch(PATCH);
	assert.deepEqual(
		rows.map((row) => [row.kind, row.old, row.new, row.text]),
		[
			["hunk", undefined, undefined, "function a() {"],
			["same", 3, 3, "x"],
			["remove", 4, undefined, "--old"],
			["add", undefined, 4, "++new"],
			["same", 5, 5, "y"],
			["note", undefined, undefined, " No newline at end of file"],
			["hunk", undefined, undefined, ""],
			["same", 20, 20, "z"],
			["add", undefined, 21, "w"],
		],
	);
	assert.deepEqual([old, added], ["x\n--old\ny\nz", "x\n++new\ny\nz\nw"]);
	assert.deepEqual(sideRange(rows, "oldIndex", { from: 2, to: 8 }), { from: 1, to: 4 });
	assert.deepEqual(sideRange(rows, "newIndex", { from: 5, to: 7 }), { from: 0, to: 0 });
});

it("keeps the open changes in the address", () => {
	const screen = { kind: "agent", id: "a1", panel: "changes" } as const;
	assert.deepEqual(screenRoute.format(screen), ["a", "a1", "changes"]);
	assert.deepEqual(screenRoute.parse(["a", "a1", "changes"]), { value: screen, inner: [] });
	assert.deepEqual(screenRoute.parse(["a", "a1"]), { value: { kind: "agent", id: "a1" }, inner: [] });
});
