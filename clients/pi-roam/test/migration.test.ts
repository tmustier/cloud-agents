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

/** The agent list as plugin versions up to 0.3.0 stored it. */
const OldSnapshot = cloudPlugin.thingValue(ConnectionKind, "snapshot", {
	version: 2,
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
			obj({ key: str(), agentId: str(), tool: str(), arguments: str(), createdAt: num(), until: num() }),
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

const oldServer = defineFacet((host) => {
	thingServer(host, ConnectionKind, {
		values: [Url, TokenRef, OldSnapshot],
		implement: ({ thing, self }) => {
			const snapshot = OldSnapshot.at(self, thing);
			return {
				url: () => self.derive([snapshot.value], () => ""),
				hasToken: () => self.derive([snapshot.value], () => false),
				error: () => self.derive([snapshot.value], ([s]) => s.error),
				agents: () => self.derive([snapshot.value], ([s]) => s.agents),
				approvals: () => self.derive([snapshot.value], ([s]) => s.approvals),
				refreshedAt: () => self.derive([snapshot.value], ([s]) => s.refreshedAt),
				refresh: async (ctx) => {
					await snapshot.update(
						() => ({ agents: [agent], approvals: [approval], refreshedAt: 5, error: "" }),
						ctx,
					);
					return null;
				},
				session: async () => {
					throw new Error("not in this test");
				},
				start: async () => "",
				startIn: async () => "",
				repositories: async () => [],
				terminal: async () => ({ url: "" }),
				agentOf: async () => ({ agent: null }),
				desktop: async () => ({ url: "" }),
				send: none,
				abort: none,
				archive: none,
				restore: none,
				stop: none,
				unwatch: none,
				unschedule: none,
				decide: none,
				configure: none,
				importFromCli: none,
			};
		},
	});
});

it("opens the agent list an older version stored", async () => {
	const root = fileURLToPath(new URL("../", import.meta.url));
	const k = await kindServer({ name: cloudPlugin.name, root, server: oldServer }, ConnectionKind, context);
	try {
		const ann = await k.person("Ann");
		const connection = await k.thingIn(k.pi);
		await k.role(k.pi, connection, { kind: "person", person: ann.person }, "viewer");
		await k.holding(ann, k.pi, connection, (ref, ctx) => ref.refresh!(ctx));
		await k.world.reload(cloudPlugin.name, context, connectionServer(fetch, piVault));
		await k.holding(ann, k.pi, connection, async (ref) => {
			assert.deepEqual(ref.agents!.value, [agent]);
			assert.deepEqual(ref.approvals!.value, [approval]);
		});
	} finally {
		await k.close();
	}
});
