// agent-default (not a user rule): 2026-12-30 — agents one search answers with, of the owner's own threads and of all others.
export const MOST_FOUND = 30;
// agent-default (not a user rule): 2026-12-30 — how much it says about a conversation that its first message has the words, where 1 is that they are in 10 of its 100 messages.
export const ASKED_WEIGHT = 1;
// agent-default (not a user rule): 2026-12-30 — the age at which a message counts for half as much as a new one.
export const HALF_AS_MUCH_MS = 14 * 24 * 3_600_000;
// agent-default (not a user rule): 2026-12-26 — words shown around a match.
export const EXCERPT_WORDS = 16;

export type SaidRow = readonly [
  id: number,
  agentId: string,
  entry: number,
  part: number | null,
  at: number,
  text: string,
];

export type SaidPage = { said: Array<SaidRow>; more: boolean };

export const searchedWords = (words: ReadonlyArray<string>): Array<string> =>
  words.filter((word) => !/^[a-z]$/i.test(word));

export const rowKey = (entry: number, part: number | null): string =>
  part === null ? `${entry}` : `${entry}-${part}`;
