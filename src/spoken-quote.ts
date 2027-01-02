export const TRANSCRIPT = `\n\n<user_voice_transcript>
These are the user's transcribed words since the previous voice handoff. Use them for details the request above left out; do not redo work already done.
`;
export const END_TRANSCRIPT = "\n</user_voice_transcript>";

export function withSpokenQuote(text: string): string {
  const at = text.lastIndexOf(TRANSCRIPT);
  if (at < 0 || !text.endsWith(END_TRANSCRIPT)) {
    return text;
  }
  const words = text
    .slice(at + TRANSCRIPT.length, -END_TRANSCRIPT.length)
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&amp;", "&");
  const task = text.slice(0, at);
  const quote = words.endsWith(`\n${task}`) ? words.slice(0, -task.length - 1) : words;
  return words === task ? task : `${task}\n\n> ${quote.replaceAll("\n", "\n> ")}`;
}
