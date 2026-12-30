let begun = 0;
let running = 0;

/**
 * Runs `work`, which has the Worker make an agent for a session of Pi's and then records whose it is. Until it has,
 * the Worker lists an agent that Pi knows no session for.
 */
export async function whileSettling<T>(work: () => Promise<T>): Promise<T> {
	begun += 1;
	running += 1;
	try {
		return await work();
	} finally {
		running -= 1;
	}
}

export type SettlingMark = { readonly begun: number };

/** Taken before a read of the Worker's list, to ask `maySettle` afterwards. */
export const settlingMark = (): SettlingMark | "running" => (running > 0 ? "running" : { begun });

/** Whether an agent in a list read since `mark`, which Pi has no session for, may be one Pi is having made. */
export const maySettle = (mark: SettlingMark | "running"): boolean => mark === "running" || mark.begun !== begun;
