import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { it } from "node:test";

const ROOT = join(import.meta.dirname, "..");
const PUBLIC = new Set(["contract.ts", "contract.web.ts", "requests.ts"]);

/** Every import of the source files in `folder`, tests left out, as `[file, what it imports]`. */
function imports(folder: string): (readonly [string, string])[] {
	return readdirSync(join(ROOT, folder), { recursive: true, encoding: "utf8" })
		.filter((file) => /\.tsx?$/.test(file) && !/(^|\/)(test|vendor)\//.test(file))
		.flatMap((file) =>
			[...readFileSync(join(ROOT, folder, file), "utf8").matchAll(/from\s+"([^"]+)"/g)].map(
				([, from = ""]) => [`${folder}/${file}`, from] as const,
			),
		);
}

it("lets the look use nothing of the core but the contract every plugin can import", () => {
	const inside = imports("cloud-coding").filter(([, from]) => from.startsWith("../cloud/"));
	assert.notEqual(inside.length, 0);
	assert.deepEqual(
		inside.filter(([, from]) => !PUBLIC.has(from.slice("../cloud/".length))),
		[],
	);
});

it("keeps the core free of the look and of Pi's coding app", () => {
	assert.deepEqual(
		imports("cloud").filter(([, from]) => from.includes("cloud-coding") || /pi-roam\/v1(\/web)?\/coding$/.test(from)),
		[],
	);
});

it("keeps what the Worker and its page share free of Pi and of both plugins", () => {
	assert.deepEqual(
		imports("shared").filter(([, from]) => !from.startsWith("./")),
		[],
	);
});
