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
