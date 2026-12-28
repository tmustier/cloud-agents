/** A model's id in words: `anthropic/claude-sonnet-5-5` is Claude Sonnet 5.5. */
export function modelName(id: string): string {
	if (id === "antigravity/default") return "Antigravity";
	const words: string[] = [];
	for (const word of (id.split("/").at(-1) ?? id).split("-")) {
		const last = words.at(-1);
		if (/^\d{1,2}$/.test(word) && last !== undefined && /^\d{1,2}$/.test(last))
			words[words.length - 1] = `${last}.${word}`;
		else words.push(word === "gpt" ? "GPT" : word.slice(0, 1).toUpperCase() + word.slice(1));
	}
	return words.join(" ");
}
