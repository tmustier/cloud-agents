/** Whose models a sign-in is for, where its provider's name doesn't say it. */
export const FAMILIES: ReadonlyMap<string, string> = new Map([
  ["anthropic", "Claude"],
  ["openai-codex", "GPT"],
  ["antigravity", "Gemini"],
]);
