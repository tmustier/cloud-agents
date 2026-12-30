import { type FacetHost, method, obj, type PiRoamPrincipal, str } from "@earendil-works/pi-roam/v1";
import { TokenRef, type TokenVault, Url } from "./connection.ts";
import { ConnectionId } from "./contract.ts";
import { cloudPlugin } from "./plugin.ts";

/** A connection's address and token, for the server's own sockets to the Worker. Never served to a page. */
export const WorkerAddress = cloudPlugin.local("worker-address", {
	version: 1,
	params: { connection: ConnectionId },
	members: { read: method(obj({}), obj({ url: str(), token: str() })) },
});

export function serveWorkerAddress(host: FacetHost<PiRoamPrincipal>, vault: TokenVault): void {
	host.serve(WorkerAddress, ({ connection }, self) => {
		const url = Url.at(self, connection).value;
		const tokenRef = TokenRef.at(self, connection).value;
		return {
			read: async (_args, ctx) => {
				if (url.value === "" || tokenRef.value === "")
					throw new Error("Not connected to a cloud-agents Worker yet.");
				const decode = async (bytes: Uint8Array) => new TextDecoder().decode(bytes);
				return { url: url.value, token: await vault.use(connection, tokenRef.value, decode, ctx) };
			},
		};
	});
}
