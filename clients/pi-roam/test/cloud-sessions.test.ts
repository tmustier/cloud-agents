import assert from "node:assert/strict";
import { it } from "node:test";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/pi-roam/v1";
import { foldersOnly } from "../cloud-machine.ts";
import { placementAt } from "../cloud-sessions.ts";
import { CloudMachine, ConnectionKind } from "../contract.ts";

const given = {
	mac: { kind: "pi.environments.this-device" },
	cloud: { kind: CloudMachine.name },
	worker: { kind: ConnectionKind.name },
};

it("runs only the Cloud machine's sessions in the cloud", () => {
	assert.deepEqual(placementAt("cloud", given), { at: "cloud", connection: "worker" });
	assert.deepEqual(placementAt("mac", given), { at: "here", connection: "" });
	assert.deepEqual(placementAt("gone", given), { at: "here", connection: "" });
});

it("refuses a cloud session without a connection rather than running it here", () => {
	assert.throws(() => placementAt("cloud", { cloud: given.cloud }), /no cloud-agents connection/);
});

it("answers for the folder Pi makes for a session, and for no file", async () => {
	const env = foldersOnly();
	const folder = "/cloud/scratch/s1";
	assert.equal((await env.createDir(folder, { recursive: true }, context)).ok, true);
	assert.deepEqual(await env.canonicalPath(folder, context), { ok: true, value: folder });
	const elsewhere = await env.canonicalPath("/etc", context);
	assert.equal(elsewhere.ok ? undefined : elsewhere.error.code, "not_found");
	assert.equal((await env.readTextFile(`${folder}/a.txt`, context)).ok, false);
	assert.equal((await env.writeFile(`${folder}/a.txt`, "x", context)).ok, false);
});
