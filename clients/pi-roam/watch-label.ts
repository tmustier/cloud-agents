/** What an agent watches: `repo#6` or `repo@abc1234` as GitHub shortens it, or a Cloudflare Worker's name. */
export function watchLabel(url: string): string {
	const worker = /\/services\/view\/([^/]+)/.exec(url)?.[1];
	if (worker !== undefined) return worker;
	const [, , repo = url, kind, name = ""] = new URL(url).pathname.split("/");
	return kind === "commit" ? `${repo}@${name.slice(0, 7)}` : `${repo}#${name}`;
}
