export type ReadPage = (signal: AbortSignal) => void;

/** Runs work once per visible, connected stretch of a page, within the supplied lifetime. */
export function readingPage(lifetime: AbortSignal) {
	const changes = new EventTarget();
	const changed = () => changes.dispatchEvent(new Event("change"));
	let away = typeof window === "undefined" || typeof document === "undefined";
	let offline = typeof navigator !== "undefined" && navigator.onLine === false;

	if (!away) {
		const options = { signal: lifetime };
		document.addEventListener("visibilitychange", changed, options);
		const network = (event: Event) => {
			offline = event.type === "offline";
			changed();
		};
		window.addEventListener("offline", network, options);
		window.addEventListener("online", network, options);
		const visit = (event: Event) => {
			away = event.type === "pagehide";
			if (!away) {
				offline = navigator.onLine === false;
			}
			changed();
		};
		window.addEventListener("pagehide", visit, options);
		window.addEventListener("pageshow", visit, options);
	}

	function isReading(whenHidden = false): boolean {
		return !lifetime.aborted && !away && !offline && (document.visibilityState === "visible" || whenHidden);
	}

	function whileReading(start: ReadPage, whenHidden?: () => boolean, paused?: (offline: boolean) => void): () => void {
		let active: AbortController | undefined;
		let stoppedOffline: boolean | undefined;
		const stop = () => {
			const before = active;
			active = undefined;
			before?.abort();
		};
		const look = () => {
			if (!isReading(whenHidden?.())) {
				stop();
				if (stoppedOffline !== offline) {
					stoppedOffline = offline;
					paused?.(offline);
				}
				return;
			}
			if (active !== undefined) {
				return;
			}
			stoppedOffline = undefined;
			active = new AbortController();
			start(active.signal);
		};
		const close = () => {
			changes.removeEventListener("change", look);
			lifetime.removeEventListener("abort", close);
			stop();
		};
		if (!lifetime.aborted) {
			changes.addEventListener("change", look);
			lifetime.addEventListener("abort", close, { once: true });
			look();
		}
		return close;
	}

	return { whileReading, isReading, changed };
}
