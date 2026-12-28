/** The id of the provider of the model `id`, such as `anthropic`. */
export const providerIn = (id: string): string => id.split("/")[0] ?? "";

/** Whose models a sign-in is for, where its provider's name doesn't say it. */
export const FAMILIES: ReadonlyMap<string, string> = new Map([
  ["anthropic", "Claude"],
  ["openai-codex", "GPT"],
  ["antigravity", "Gemini"],
]);
