import type { Context } from "@earendil-works/pi-roam/v1";
import { useAction } from "@earendil-works/pi-roam/v1/web";
import { useEffect } from "react";

const LIST_EVERY_MS = 5_000; // agent-default (not a user rule): 2026-12-21

/** When this page last asked for the list, whichever part of it did. */
let askedAt = 0;

/** Keeps the connection's agents fresh while the page shows. */
export function useFreshList(
	read: { readonly refresh: (ctx: Context) => Promise<unknown> } | undefined,
	enabled: boolean,
): void {
	const { overlap } = useAction();
	useEffect(() => {
		if (!enabled || read === undefined) return;
		const run = () => {
			if (document.visibilityState !== "visible" || Date.now() - askedAt < LIST_EVERY_MS / 2) return;
			askedAt = Date.now();
			void overlap((ctx) => read.refresh(ctx));
		};
		run();
		const timer = setInterval(run, LIST_EVERY_MS);
		document.addEventListener("visibilitychange", run);
		return () => {
			clearInterval(timer);
			document.removeEventListener("visibilitychange", run);
		};
	}, [read, enabled, overlap]);
}
