import type { Context } from "@earendil-works/pi-roam/v1";
import { useAction } from "@earendil-works/pi-roam/v1/web";
import { useEffect } from "react";

const LIST_EVERY_MS = 5_000; // agent-default (not a user rule): 2026-12-21

/** When this page last asked for each connection's list, whichever part of it did. */
const askedByKey = new Map<string, number>();
const askedByReader = new WeakMap<object, number>();

export function shouldRefreshList(key: string | object, now: number, minIntervalMs = LIST_EVERY_MS / 2): boolean {
	const last = typeof key === "string" ? (askedByKey.get(key) ?? 0) : (askedByReader.get(key) ?? 0);
	if (now - last < minIntervalMs) return false;
	if (typeof key === "string") askedByKey.set(key, now);
	else askedByReader.set(key, now);
	return true;
}

/** Keeps the connection's agents fresh while the page shows. */
export function useFreshList(
	read: { readonly refresh: (ctx: Context) => Promise<unknown> } | undefined,
	enabled: boolean,
	connection?: string,
): void {
	const { overlap } = useAction();
	useEffect(() => {
		if (!enabled || read === undefined) return;
		const key = connection ?? read;
		const run = () => {
			if (document.visibilityState !== "visible" || !shouldRefreshList(key, Date.now())) return;
			void overlap((ctx) => read.refresh(ctx));
		};
		run();
		const timer = setInterval(run, LIST_EVERY_MS);
		document.addEventListener("visibilitychange", run);
		return () => {
			clearInterval(timer);
			document.removeEventListener("visibilitychange", run);
		};
	}, [read, enabled, connection, overlap]);
}
