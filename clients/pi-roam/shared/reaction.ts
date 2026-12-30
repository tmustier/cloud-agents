const EMOJI = String.raw`\p{Extended_Pictographic}(?:\uFE0F|\p{Emoji_Modifier})?`;
const ONE_EMOJI = new RegExp(String.raw`^(?:${EMOJI}(?:\u200D${EMOJI})*|\p{Regional_Indicator}{2})$`, "u");

/** The emoji an agent answered with, when that is all it said: it goes on the message it answers. */
export function reactionOf(text: string): string | undefined {
	const said = text.trim();
	return ONE_EMOJI.test(said) ? said : undefined;
}
