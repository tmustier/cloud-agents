/** What an agent watches: `repo#6` or `repo@abc1234` as GitHub shortens it, a Worker or a paired runner. */
export function watchLabel(url: string): string {
	if (isRunnerWatch(url)) return url === "runner:mac" ? "the Mac" : `runner ${url.slice("runner:".length)}`;
	const worker = workerOf(url);
	if (worker !== undefined) return worker;
	const [, , repo = url, kind, name = ""] = new URL(url).pathname.split("/");
	return kind === "commit" ? `${repo}@${name.slice(0, 7)}` : `${repo}#${name}`;
}

const workerOf = (url: string): string | undefined => /\/services\/view\/([^/]+)/.exec(url)?.[1];

export const isWorkerWatch = (url: string): boolean => workerOf(url) !== undefined;

export const isRunnerWatch = (url: string): boolean => url.startsWith("runner:");

/** Whether it waits for the checks of a commit, which end by themselves. */
export const isCommitWatch = (url: string): boolean => /^https:\/\/github\.com\/[^/]+\/[^/]+\/commit\//.test(url);
