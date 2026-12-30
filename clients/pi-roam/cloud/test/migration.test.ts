import assert from "node:assert/strict";
import { it } from "node:test";
import { fileURLToPath } from "node:url";
import { arr, BACKGROUND_CONTEXT as context, defineFacet, num, obj, opt, str } from "@earendil-works/pi-roam/v1";
import { thingServer } from "@earendil-works/pi-roam/v1/server";
import { kindServer } from "@earendil-works/pi-roam/v1/testing";
import { piVault, TokenRef, Url } from "../connection.ts";
import { ConnectionKind } from "../contract.ts";
import { cloudPlugin } from "../plugin.ts";
import { connectionServer } from "../server.ts";

/** The list as an older version of the plugin stored it. */
const storedAt = (version: number) =>
	cloudPlugin.thingValue(ConnectionKind, "snapshot", {
		version,
		schema: obj({
			agents: arr(
				obj({
					id: str(),
					name: str(),
					task: str(),
					model: str(),
					status: str(),
					activity: opt(str()),
					parentId: opt(str()),
					pendingApprovals: num(),
					usageCost: num(),
					createdAt: num(),
					updatedAt: num(),
				}),
			),
			approvals: arr(
				obj({
					key: str(),
					agentId: str(),
					taskId: opt(str()),
					tool: str(),
					arguments: str(),
					createdAt: num(),
					until: num(),
				}),
			),
			refreshedAt: num(),
			error: str(),
		}),
		empty: { agents: [], approvals: [], refreshedAt: 0, error: "" },
	});
const agent = {
	id: "a1",
	name: "a1",
	task: "t",
	model: "m",
	status: "idle",
	pendingApprovals: 0,
	usageCost: 0,
	createdAt: 1,
	updatedAt: 1,
};
const approval = { key: "k", agentId: "a1", tool: "t", arguments: "{}", createdAt: 1, until: 2 };
const none = async () => null;
const never = async (): Promise<never> => {
	throw new Error("not in this test");
};

/** A server of that version, whose `refresh` stores `approvals`. */
const serverAt = (version: number, approvals: readonly (typeof approval & { taskId?: string })[]) => {
	const OldSnapshot = storedAt(version);
	return defineFacet((host) => {
		thingServer(host, ConnectionKind, {
			values: [Url, TokenRef, OldSnapshot],
			implement: ({ thing, self }) => {
				const snapshot = OldSnapshot.at(self, thing);
				return {
					url: () => self.derive([snapshot.value], () => ""),
					hasToken: () => self.derive([snapshot.value], () => false),
					error: () => self.derive([snapshot.value], ([s]) => s.error),
					agents: () => self.derive([snapshot.value], ([s]) => s.agents),
					approvals: () => self.derive([snapshot.value], () => []),
					refreshedAt: () => self.derive([snapshot.value], ([s]) => s.refreshedAt),
					sessions: () => self.derive([snapshot.value], () => []),
					refresh: async (ctx) => {
						await snapshot.update(
							() => ({ agents: [agent], approvals: [...approvals], refreshedAt: 5, error: "" }),
							ctx,
						);
						return null;
					},
					agentOf: async () => ({ agent: null }),
					desktop: async () => ({ url: "" }),
					list: never,
					start: never,
					send: never,
					answer: never,
					skip: none,
					fileUrl: never,
					wait: never,
					restore: never,
					abort: none,
					stop: none,
					seen: none,
					unwatch: none,
					unschedule: none,
					decide: none,
					configure: none,
					importFromCli: none,
				};
			},
		});
	});
};

/** What today's plugin reads of a list stored by `old`. */
async function reopened(old: ReturnType<typeof serverAt>) {
	const root = fileURLToPath(new URL("../", import.meta.url));
	const k = await kindServer({ name: cloudPlugin.name, root, server: old }, ConnectionKind, context);
	try {
		const ann = await k.person("Ann");
		const connection = await k.thingIn(k.pi);
		await k.role(k.pi, connection, { kind: "person", person: ann.person }, "viewer");
		await k.holding(ann, k.pi, connection, (ref, ctx) => ref.refresh!(ctx));
		await k.world.reload(cloudPlugin.name, context, connectionServer(fetch, piVault));
		return await k.holding(ann, k.pi, connection, async (ref) => ({
			agents: ref.agents!.value,
			approvals: ref.approvals!.value,
		}));
	} finally {
		await k.close();
	}
}

it("opens the agent list an older version stored, without approvals that don't say which call asked", async () => {
	assert.deepEqual(await reopened(serverAt(2, [approval])), { agents: [agent], approvals: [] });
});

it("keeps the approvals of the last version, which do", async () => {
	const named = { ...approval, taskId: "7" };
	assert.deepEqual(await reopened(serverAt(7, [named])), { agents: [agent], approvals: [named] });
});

it("keeps the list of the version before agents' questions, plans and topics were in it", async () => {
	const named = { ...approval, taskId: "7" };
	assert.deepEqual(await reopened(serverAt(8, [named])), { agents: [agent], approvals: [named] });
});
