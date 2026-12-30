import { EventEmitter } from "node:events";

/** A page's end of the desktop relay, and the Worker's behind it. */
export function relayEnds() {
	const page = Object.assign(new EventEmitter(), {
		OPEN: 1 as const,
		readyState: 1 as 0 | 1 | 2 | 3,
		bufferedAmount: 0,
		sent: [] as unknown[],
		closed: undefined as number | undefined,
		send: (data: unknown) => void page.sent.push(data),
		close: (code?: number) => {
			if (page.closed !== undefined) return;
			page.closed = code;
			page.readyState = 3;
			page.emit("close");
		},
	});
	const upstream = Object.assign(new EventTarget(), {
		readyState: 0 as 0 | 1 | 2 | 3,
		binaryType: "blob" as const,
		sent: [] as unknown[],
		closed: false,
		send: (data: unknown) => void upstream.sent.push(data),
		close: () => {
			upstream.closed = true;
		},
	});
	const asked: string[] = [];
	const connect = (url: URL, token: string) => {
		asked.push(`${url} ${token}`);
		return upstream;
	};
	return { page, upstream, asked, connect };
}
