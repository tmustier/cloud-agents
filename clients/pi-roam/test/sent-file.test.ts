import assert from "node:assert/strict";
import { it } from "node:test";
import { repliesTo } from "../likely-replies.ts";
import { sentFiles, showsAs } from "../sent-file.ts";

it("reads the files a send_file result names, the one from before last", () => {
	const after = 'Uploaded file "after \\"new\\".png" (2048 bytes, image/png). fileId=7c1f-22 640×480 px';
	assert.deepEqual(sentFiles(after), [
		{ id: "7c1f-22", name: 'after \\"new\\".png', contentType: "image/png", size: 2048 },
	]);
	const both = `${after}\nBefore it: Uploaded file "before.png" (1024 bytes, image/png). fileId=aa-1 640×480 px\nShown before and after: The list`;
	assert.deepEqual(
		sentFiles(both).map(({ id }) => id),
		["7c1f-22", "aa-1"],
	);
	assert.deepEqual(sentFiles("Provide either `path` or `content`, not both."), []);
});

it("shows pictures, recordings and web pages, and names every other file", () => {
	const as = (contentType: string) => showsAs({ contentType });
	assert.equal(as("image/png"), "picture");
	assert.equal(as("image/svg+xml"), "picture");
	assert.equal(as("video/mp4"), "video");
	assert.equal(as("text/html; charset=utf-8"), "page");
	assert.equal(as("TEXT/HTML"), "page");
	assert.equal(as("text/plain; charset=utf-8"), "name");
	assert.equal(as("application/pdf"), "name");
});

it("offers likely replies only to an agent that rests with nothing else open", () => {
	const row = { status: "idle", replies: ["Yes", "Go on"], pendingApprovals: 0 };
	assert.deepEqual(repliesTo(row), ["Yes", "Go on"]);
	assert.deepEqual(repliesTo({ ...row, status: "running" }), []);
	assert.deepEqual(repliesTo({ ...row, pendingApprovals: 1 }), []);
	assert.deepEqual(repliesTo({ ...row, asks: [{ id: "q", question: "Which?", options: [], at: 1 }] }), []);
	assert.deepEqual(repliesTo({ ...row, replies: undefined }), []);
	assert.deepEqual(repliesTo(undefined), []);
});
