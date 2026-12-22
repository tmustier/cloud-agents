/** The messages of the Worker's terminal socket, as `src/terminal.ts` there defines them. Binary frames are bytes. */
export type TerminalServerMessage =
	| { readonly type: "attached" | "live" | "pong" }
	| { readonly type: "exit"; readonly code: number }
	| { readonly type: "failed"; readonly reason: string };

export type TerminalClientMessage =
	| { readonly type: "resize"; readonly cols: number; readonly rows: number }
	| { readonly type: "ack"; readonly bytes: number }
	| { readonly type: "ping" };

/** Closes after which the page waits for the person; every other close is followed by a new connection. */
export const CLOSED = { exited: 4000, elsewhere: 4001, failed: 4002, forbidden: 4403 } as const;
