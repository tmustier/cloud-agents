/** What an agent watches on GitHub, as GitHub itself shortens it: `repo#6`, or `repo@abc1234` for a commit. */
export function watchLabel(url: string): string {
	const [, , repo = url, kind, name = ""] = new URL(url).pathname.split("/");
	return kind === "commit" ? `${repo}@${name.slice(0, 7)}` : `${repo}#${name}`;
}
