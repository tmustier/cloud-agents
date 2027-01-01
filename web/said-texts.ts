import {
  ASKED_WEIGHT,
  EXCERPT_WORDS,
  HALF_AS_MUCH_MS,
  MOST_FOUND,
  rowKey,
  searchedWords,
} from "../src/search-rank.ts";
import type { SaidRow } from "../src/search-rank.ts";
import { plain, startsOf, wordsOf } from "../src/search-words.ts";
import type { Found } from "../src/said.ts";

const unitsKnown = new Map<string, string>();

function unitOf(unit: string): string {
  let known = unitsKnown.get(unit);
  if (known === undefined) {
    const base = plain(unit);
    known = /[\p{L}\p{N}\p{M}]/u.test(unit) ? (base.length === 1 ? base : unit) : " ";
    unitsKnown.set(unit, known);
  }
  return known;
}

/** `text` in small letters without accents, and a space for all that is no letter or digit. Each letter stays where it was. */
export function lettersOf(text: string): string {
  const lower = text.toLowerCase();
  const same =
    lower.length === text.length
      ? lower
      : Array.from({ length: text.length }, (_, at) => (text[at] ?? "").toLowerCase()[0]).join("");
  return same.replaceAll(/[^a-z0-9 ]/g, unitOf);
}

/** The words that a message has in a row for one way to write a word of the query: "src/agent" is two. */
type Form = { first: string; others: ReadonlyArray<string> };

const formsOf = (word: string): Array<Form> =>
  startsOf(word.normalize("NFC")).flatMap((start) => {
    const [first, ...others] = lettersOf(start).split(" ").filter(Boolean);
    return first === undefined ? [] : [{ first, others }];
  });

const SPACE = 32;
const endsWord = (text: string, at: number) => at >= text.length || text.charCodeAt(at) === SPACE;

/** Where `others` end if they follow on a word that ends at `from`, or -1. The last may go on. */
function endOf(text: string, others: ReadonlyArray<string>, from: number): number {
  let end = from;
  for (const word of others) {
    if (!endsWord(text, end)) {
      return -1;
    }
    while (text.charCodeAt(end) === SPACE) {
      end += 1;
    }
    if (!text.startsWith(word, end)) {
      return -1;
    }
    end += word.length;
  }
  return end;
}

function placeOf(text: string, { first, others }: Form, from = 0): [number, number] | undefined {
  for (let at = text.indexOf(first, from); at !== -1; at = text.indexOf(first, at + 1)) {
    if (at === 0 || text.charCodeAt(at - 1) === SPACE) {
      const end = endOf(text, others, at + first.length);
      if (end !== -1) {
        return [at, end];
      }
    }
  }
  return undefined;
}

type Message = { row: SaidRow; letters: string; agent: AgentTexts };
type AgentTexts = { count: number; first: number };
type Place = { from: number; to: number; word: number };

const wordEnd = (text: string, at: number): number => {
  const end = text.indexOf(" ", at);
  return end === -1 ? text.length : end;
};

// agent-default (not a user rule): 2027-01-02 — words before the first match in an excerpt, and letters in which its other matches may stand.
const WORDS_BEFORE = 4;
const WITHIN = 90;

/** The words around the matches, cut before and after each matching word. */
function excerptOf(text: string, letters: string, words: ReadonlyArray<Array<Form>>) {
  const places: Array<Place> = [];
  for (const [word, forms] of words.entries()) {
    for (const form of forms) {
      let found = placeOf(letters, form);
      while (found !== undefined) {
        const to = wordEnd(letters, found[1]);
        places.push({ from: found[0], to, word });
        found = placeOf(letters, form, to);
      }
    }
  }
  places.sort((a, b) => a.from - b.from || b.to - a.to);
  let best = 0;
  let most = 0;
  for (const [index, { from }] of places.entries()) {
    const near = new Set<number>();
    for (let at = index; at < places.length; at++) {
      const place = places[at];
      if (place === undefined || place.from > from + WITHIN) {
        break;
      }
      near.add(place.word);
    }
    if (near.size > most) {
      most = near.size;
      best = index;
    }
    if (most === words.length) {
      break;
    }
  }
  let from = places[best]?.from ?? 0;
  let count = 0;
  for (let at = from - 1; at >= 0 && count < WORDS_BEFORE; at--) {
    if (letters.charCodeAt(at) !== SPACE && (at === 0 || letters.charCodeAt(at - 1) === SPACE)) {
      from = at;
      count += 1;
    }
  }
  let to = from;
  for (let left = EXCERPT_WORDS; left > 0 && to < letters.length; left--) {
    while (letters.charCodeAt(to) === SPACE) {
      to += 1;
    }
    to = wordEnd(letters, to);
  }
  const isWhole = letters.slice(0, from).trim() === "";
  const pieces: Array<string> = [];
  let at = isWhole ? 0 : from;
  let open = isWhole ? "" : "…";
  for (const place of places) {
    if (place.from >= at && place.to <= to) {
      pieces.push(open + text.slice(at, place.from), text.slice(place.from, place.to));
      open = "";
      at = place.to;
    }
  }
  const isEnd = letters.slice(to).trim() === "";
  pieces.push(open + text.slice(at, isEnd ? undefined : to) + (isEnd ? "" : "…"));
  return pieces;
}

/** What was said in the owner's own threads, in memory, and searched there as `SaidIndex` in `src/said.ts` does. */
export class SaidTexts {
  #messages: Array<Message> = [];
  #agents = new Map<string, AgentTexts>();
  /** Which messages have a word, for the words typed since the last message came. */
  #having = new Map<string, Array<number>>();

  get size(): number {
    return this.#messages.length;
  }

  add(rows: ReadonlyArray<SaidRow>, letters: ReadonlyArray<string>): void {
    for (const [index, row] of rows.entries()) {
      const [, agentId, entry] = row;
      let agent = this.#agents.get(agentId);
      if (agent === undefined) {
        agent = { count: 0, first: entry };
        this.#agents.set(agentId, agent);
      }
      agent.count += 1;
      agent.first = Math.min(agent.first, entry);
      this.#messages.push({ row, letters: letters[index] ?? "", agent });
    }
    this.#having.clear();
  }

  #with(word: string, forms: ReadonlyArray<Form>): Array<number> {
    const known = this.#having.get(word);
    if (known !== undefined) {
      return known;
    }
    const before = this.#narrowed(word, forms);
    const having: Array<number> = [];
    const look = (index: number) => {
      const message = this.#messages[index];
      if (
        message !== undefined &&
        forms.some((form) => placeOf(message.letters, form) !== undefined)
      ) {
        having.push(index);
      }
    };
    if (before === undefined) {
      for (let index = 0; index < this.#messages.length; index++) {
        look(index);
      }
    } else {
      before.forEach(look);
    }
    this.#having.set(word, having);
    return having;
  }

  /** The messages that had the start of `word`, as it was being typed. */
  #narrowed(word: string, forms: ReadonlyArray<Form>): Array<number> | undefined {
    for (let length = word.length - 1; length > 0; length--) {
      const start = word.slice(0, length);
      const having = this.#having.get(start);
      if (having !== undefined) {
        const wider = formsOf(start);
        const covers = forms.every(({ first, others }) =>
          wider.some((one) =>
            one.others.length === 0 && others.length === 0 ? first.startsWith(one.first) : false,
          ),
        );
        return covers ? having : undefined;
      }
    }
    return undefined;
  }

  search(text: string, now = Date.now()): Array<Found> {
    const words = searchedWords(wordsOf(text)).map((word) => ({ word, forms: formsOf(word) }));
    if (words.length === 0) {
      return [];
    }
    const having = words.map(({ word, forms }) => this.#with(word, forms));
    const times = new Uint8Array(this.#messages.length);
    for (const list of having) {
      for (const index of list) {
        times[index] = (times[index] ?? 0) + 1;
      }
    }
    const shown = this.#together(times, words.length, now);
    const rest = MOST_FOUND - shown.length;
    if (words.length > 1 && rest > 0) {
      shown.push(...this.#apart(having, times, new Set(shown.map(agentOf)), rest));
    }
    const forms = words.map((word) => word.forms);
    return shown.map(({ row: [, agentId, entry, part, at, said], letters }) => ({
      agentId,
      row: rowKey(entry, part),
      at,
      excerpt: excerptOf(said, letters, forms),
    }));
  }

  /** The newest message with all words of each agent, and first the agents whose conversation is about them. */
  #together(times: Uint8Array, count: number, now: number): Array<Message> {
    const hits = new Map<AgentTexts, { newest: Message; times: number; asked: boolean }>();
    for (const [index, has] of times.entries()) {
      const message = has === count ? this.#messages[index] : undefined;
      if (message === undefined) {
        continue;
      }
      const entry = message.row[2];
      const asked = entry === message.agent.first;
      const hit = hits.get(message.agent);
      if (hit === undefined) {
        hits.set(message.agent, { newest: message, times: 1, asked });
      } else {
        hit.times += 1;
        hit.asked ||= asked;
        if (entry > hit.newest.row[2]) {
          hit.newest = message;
        }
      }
    }
    return [...hits]
      .map(([agent, hit]) => {
        const weight = hit.times / Math.sqrt(agent.count) + (hit.asked ? ASKED_WEIGHT : 0);
        const at = hit.newest.row[4];
        return { ...hit, at, weight: weight / (1 + (now - at) / HALF_AS_MUCH_MS) };
      })
      .toSorted((a, b) => b.weight - a.weight || b.at - a.at)
      .slice(0, MOST_FOUND)
      .map(({ newest }) => newest);
  }

  /** Of the agents that have every word, but in no one message, the newest message that has most of them. */
  #apart(
    having: ReadonlyArray<ReadonlyArray<number>>,
    times: Uint8Array,
    exclude: ReadonlySet<string>,
    most: number,
  ): Array<Message> {
    let agents: Set<string> | undefined;
    for (const list of having) {
      const here = new Set<string>();
      for (const index of list) {
        const message = this.#messages[index];
        const id = message?.row[1];
        if (id !== undefined && !exclude.has(id) && (agents?.has(id) ?? true)) {
          here.add(id);
        }
      }
      agents = here;
    }
    const best = new Map<string, { message: Message; has: number }>();
    for (const [index, has] of times.entries()) {
      const message = has === 0 ? undefined : this.#messages[index];
      if (message === undefined || agents?.has(message.row[1]) !== true) {
        continue;
      }
      const known = best.get(message.row[1]);
      if (known === undefined || has >= known.has) {
        best.set(message.row[1], { message, has });
      }
    }
    return [...best.values()]
      .toSorted((a, b) => b.has - a.has || b.message.row[4] - a.message.row[4])
      .slice(0, most)
      .map(({ message }) => message);
  }
}

const agentOf = ({ row }: Message): string => row[1];
