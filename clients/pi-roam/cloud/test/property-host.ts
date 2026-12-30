import { fileURLToPath } from "node:url";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/pi-roam/v1";
import { kindServer } from "@earendil-works/pi-roam/v1/testing";
import { ConnectionKind } from "../contract.ts";
import { cloudPlugin } from "../plugin.ts";
import { connectionServer } from "../server.ts";
import type { FetchLike } from "../worker-api.ts";

// Pi Roam's contracts are registered by identity; tests in the root need the plugin's copy of the SDK too.
export { context };
export { ids } from "@earendil-works/pi-roam/v1/testing";

export function piHost(fetchImpl: FetchLike) {
	const server = connectionServer(fetchImpl, {
		put: async () => "key",
		replace: async () => {},
		use: async (_thing, _token, read) => read(new TextEncoder().encode("test-token")),
	});
	return kindServer(
		{ name: cloudPlugin.name, root: fileURLToPath(new URL("../", import.meta.url)), server },
		ConnectionKind,
		context,
	);
}

export { sessionOf } from "@earendil-works/pi-roam/v1";
export { Things } from "@earendil-works/pi-roam/v1/server";

export async function configurePi(host: Awaited<ReturnType<typeof piHost>>) {
	const admin = await host.person("Sam");
	const connection = await host.thingIn(host.pi);
	await host.role(host.pi, connection, { kind: "person", person: admin.person }, "admin");
	await host.holding(admin, host.pi, connection, async (ref, ctx) => {
		if (!ref.configure) throw new Error("Missing admin permission");
		await ref.configure({ url: "https://worker.example", token: "test-token" }, ctx);
	});
	return { admin, connection };
}
