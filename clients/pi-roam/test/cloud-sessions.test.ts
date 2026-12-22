import assert from "node:assert/strict";
import { it } from "node:test";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/pi-roam/v1";
import { cloudFiles, sessionOf } from "../cloud-machine.ts";
import { placementAt } from "../cloud-sessions.ts";
import { CloudMachine, ConnectionKind } from "../contract.ts";
import { HERE } from "../placements.ts";

const given = {
	mac: { kind: "pi.environments.this-device" },
	cloud: { kind: CloudMachine.name },
	worker: { kind: ConnectionKind.name },
};

it("runs only the Cloud machine's sessions in the cloud", () => {
	assert.deepEqual(placementAt({ machine: "cloud", folder: `/cloud/scratch/${S1}` }, given), {
		at: "cloud",
		connection: "worker",
		agent: "",
		archived: false,
	});
	assert.equal(placementAt({ machine: "cloud", folder: `/cloud/agents/${S2}` }, given).agent, S2);
	assert.deepEqual(placementAt({ machine: "mac", folder: "/" }, given), HERE);
	assert.deepEqual(placementAt({ machine: "gone", folder: "/" }, given), HERE);
});

it("refuses a cloud session without a connection rather than running it here", () => {
	assert.throws(
		() => placementAt({ machine: "cloud", folder: "/" }, { cloud: given.cloud }),
		/no cloud-agents connection/,
	);
});

const S1 = "01a29e82-ee51-77d1-a846-da127078d74d";
const S2 = "01a29e92-a30e-77d1-a846-dd0a5c6a8667";

it("knows whose sandbox a path is in", () => {
	assert.equal(sessionOf(`/cloud/scratch/${S1}/demo/a.txt`), S1);
	assert.equal(sessionOf(`/cloud/uploads/${S1}`), S1);
	assert.equal(sessionOf(`/cloud/agents/${S1}/a.txt`), S1);
	assert.equal(sessionOf(`/cloud/scratch/${S1}/../${S2}/a.txt`), S2);
	assert.equal(sessionOf(`/cloud/scratch/${S1}-other`), undefined);
	assert.equal(sessionOf("/cloud"), undefined);
	assert.equal(sessionOf("/etc/passwd"), undefined);
});

it("makes a session's folder without waking its sandbox", async () => {
	const env = cloudFiles(() => {
		throw new Error("woke a sandbox");
	});
	const folder = `/cloud/scratch/${S1}`;
	assert.equal((await env.createDir(folder, { recursive: true }, context)).ok, true);
	assert.deepEqual(await env.canonicalPath(folder, context), { ok: true, value: folder });
	assert.equal((await env.fileInfo(folder, context)).ok, true);
});

it("refuses what is in no session's sandbox, or in two", async () => {
	const env = cloudFiles(() => {
		throw new Error("woke a sandbox");
	});
	for (const path of ["/", "/cloud", "/etc"]) assert.equal((await env.canonicalPath(path, context)).ok, false);
	assert.equal((await env.renameFile(`/cloud/scratch/${S1}/a`, `/cloud/scratch/${S2}/a`, context)).ok, false);
});
