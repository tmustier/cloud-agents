import assert from "node:assert/strict";
import { it } from "node:test";
import { maySettle, settlingMark, whileSettling } from "../settling.ts";

it("leaves an agent alone that Pi may be having made, however the list's read falls around it", async () => {
	const quiet = settlingMark();
	assert.equal(maySettle(quiet), false, "nothing was being made: an unknown agent is someone else's");

	const made = Promise.withResolvers<void>();
	const settle = whileSettling(() => made.promise);
	assert.equal(maySettle(quiet), true, "one began after the list's read began");
	assert.equal(maySettle(settlingMark()), true, "one runs as the read begins");
	made.resolve();
	await settle;
	assert.equal(maySettle(quiet), true, "it ended before the read's answer was looked at");
	assert.equal(maySettle(settlingMark()), false, "it ended before the next read began, and Pi knows its agent");
});

it("stops waiting when the making fails", async () => {
	await assert.rejects(whileSettling(() => Promise.reject(new Error("no such repository"))));
	assert.equal(maySettle(settlingMark()), false);
});
