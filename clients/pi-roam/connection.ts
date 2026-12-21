import type { Ctx, PiRoamPrincipal, ThingId, Watchable } from "@earendil-works/pi-roam/v1";
import { str } from "@earendil-works/pi-roam/v1";
import { Secrets, withSecret } from "@earendil-works/pi-roam/v1/server/secrets";
import { ConnectionKind } from "./contract.ts";
import { cloudPlugin } from "./plugin.ts";
import { type FetchLike, type WorkerApi, workerApi } from "./worker-api.ts";

type Context = Ctx<PiRoamPrincipal>;

export const Url = cloudPlugin.thingValue(ConnectionKind, "url", { version: 1, schema: str(), empty: "" });
export const TokenRef = cloudPlugin.thingValue(ConnectionKind, "token-ref", { version: 1, schema: str(), empty: "" });

export type TokenVault = {
	put(thing: ThingId, value: Uint8Array, ctx: Context): Promise<string>;
	replace(thing: ThingId, token: string, value: Uint8Array, ctx: Context): Promise<unknown>;
	use<T>(thing: ThingId, token: string, fn: (value: Uint8Array) => Promise<T>, ctx: Context): Promise<T>;
};

export const piVault: TokenVault = {
	put: async (thing, value, ctx) => (await ctx.get(Secrets, {})).put({ thing, value }, ctx),
	replace: async (thing, token, value, ctx) => (await ctx.get(Secrets, {})).replace({ thing, token, value }, ctx),
	use: async (thing, token, fn, ctx) => withSecret(await ctx.get(Secrets, {}), { thing, token }, fn, ctx),
};

export function apiOf(of: {
	readonly thing: ThingId;
	readonly url: Watchable<string>;
	readonly tokenRef: Watchable<string>;
	readonly fetchImpl: FetchLike;
	readonly vault: TokenVault;
}) {
	return async <T>(ctx: Context, fn: (api: WorkerApi) => Promise<T>): Promise<T> => {
		const base = of.url.value;
		const ref = of.tokenRef.value;
		if (base === "" || ref === "") throw new Error("Not connected to a cloud-agents Worker yet.");
		return of.vault.use(
			of.thing,
			ref,
			(bytes) => fn(workerApi(of.fetchImpl, base, new TextDecoder().decode(bytes))),
			ctx,
		);
	};
}
