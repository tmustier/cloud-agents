import type { JsonObject } from "@earendil-works/pi-durable";
import { isJsonObject } from "./parse.ts";

export type AskOption = {
  label: string;
  /** What picking it sets off. */
  effect?: string;
};

/** A question of an agent's to its owner, open until it is answered, withdrawn or overtaken by what they write. */
export type Ask = {
  id: string;
  question: string;
  /** Why the agent asks, or why it would pick what it would. */
  why?: string;
  options: Array<AskOption>;
  /** The label of the option the agent would take. */
  pick?: string;
  at: number;
};

export type AskAnswer = { id: string; text: string };

export const QUESTION_CLOSED = "This question is not open any more.";

// agent-default (not a user rule): 2026-12-27 — sizes that a person takes in on a phone.
const MOST = { asks: 10, options: 5, question: 200, label: 60, words: 300, answer: 4000 };

function line(value: unknown, most: number, name: string): string | Error {
  if (typeof value !== "string" || value.trim() === "") {
    return new Error(`${name} is missing`);
  }
  const said = value.trim();
  return said.length > most
    ? new Error(`${name} is longer than ${most} characters: "${said.slice(0, 40)}…"`)
    : said;
}

function readOption(value: unknown): AskOption | Error {
  const given: JsonObject = isJsonObject(value) ? value : { label: "" };
  const label = line(given["label"], MOST.label, "An option's label");
  if (label instanceof Error) {
    return label;
  }
  if (given["effect"] === undefined) {
    return { label };
  }
  const effect = line(given["effect"], MOST.words, "An option's effect");
  return effect instanceof Error ? effect : { label, effect };
}

function readAsk(value: unknown, before: ReadonlyArray<Ask>, now: number): Ask | Error {
  const given: JsonObject = isJsonObject(value) ? value : {};
  const question = line(given["question"], MOST.question, "A question");
  if (question instanceof Error) {
    return question;
  }
  const listed: ReadonlyArray<unknown> = Array.isArray(given["options"]) ? given["options"] : [];
  if (listed.length === 1 || listed.length > MOST.options) {
    return new Error(`"${question}" needs 2 to ${MOST.options} options, or none`);
  }
  const options: Array<AskOption> = [];
  for (const one of listed) {
    const option = readOption(one);
    if (option instanceof Error) {
      return option;
    }
    if (options.some(({ label }) => label === option.label)) {
      return new Error(`"${question}" has the option "${option.label}" twice`);
    }
    options.push(option);
  }
  const ask: Ask = { id: crypto.randomUUID(), question, options, at: now };
  if (given["why"] !== undefined) {
    const why = line(given["why"], MOST.words, "why");
    if (why instanceof Error) {
      return why;
    }
    ask.why = why;
  }
  if (given["pick"] !== undefined) {
    const pick = given["pick"];
    if (!options.some(({ label }) => label === pick) || typeof pick !== "string") {
      return new Error(`pick must be the label of one of the options of "${question}"`);
    }
    ask.pick = pick;
  }
  const same = before.find(
    (one) =>
      one.question === question &&
      one.why === ask.why &&
      one.pick === ask.pick &&
      one.options.length === options.length &&
      options.every(
        ({ label, effect }, index) =>
          one.options[index]?.label === label && one.options[index]?.effect === effect,
      ),
  );
  return same === undefined ? ask : { ...ask, id: same.id };
}

/** Reads the arguments of `ask_owner`: all that is asked from now on, in place of the questions open `before`. */
export function readAsks(
  args: unknown,
  before: ReadonlyArray<Ask>,
  now: number,
): Array<Ask> | Error {
  const listed = isJsonObject(args) ? args["questions"] : undefined;
  if (!Array.isArray(listed)) {
    return new Error("questions is missing: a list, empty to withdraw all of them");
  }
  if (listed.length > MOST.asks) {
    return new Error(`Ask at most ${MOST.asks} questions at a time`);
  }
  const asks: Array<Ask> = [];
  for (const value of listed) {
    const ask = readAsk(value, before, now);
    if (ask instanceof Error) {
      return ask;
    }
    if (asks.some(({ question }) => question === ask.question)) {
      return new Error(`"${ask.question}" is there twice`);
    }
    asks.push(ask);
  }
  return asks;
}

/** Reads what a person answered; undefined when it is no such thing. */
export function readAnswers(value: unknown): Array<AskAnswer> | undefined {
  if (!Array.isArray(value) || value.length === 0) {
    return undefined;
  }
  const answers: Array<AskAnswer> = [];
  for (const one of value) {
    if (!isJsonObject(one) || typeof one["id"] !== "string" || typeof one["text"] !== "string") {
      return undefined;
    }
    const text = one["text"].trim();
    if (text === "" || text.length > MOST.answer) {
      return undefined;
    }
    answers.push({ id: one["id"], text });
  }
  return answers;
}

/** The message that brings `answers` to the agent, each with its question, and what stays open after it. */
export function settle(
  open: ReadonlyArray<Ask>,
  answers: ReadonlyArray<AskAnswer>,
): { text: string; left: Array<Ask> } | undefined {
  const answered = open.flatMap((ask) => {
    const answer = answers.find(({ id }) => id === ask.id);
    return answer === undefined ? [] : [`${ask.question}\n→ ${answer.text}`];
  });
  if (answered.length === 0 || answered.length !== answers.length) {
    return undefined;
  }
  const left = open.filter(({ id }) => answers.every((answer) => answer.id !== id));
  const rest = left.length === 0 ? [] : [`Not answered yet: ${left.map(asked).join(" · ")}`];
  return { text: [...answered, ...rest].join("\n\n"), left };
}

const asked = ({ question }: Ask) => question;

/** What stays open once the owner closed the questions `ids` without an answer, and what the agent is told of them. */
export function skip(open: ReadonlyArray<Ask>, ids: ReadonlyArray<string>) {
  const skipped = open.filter(({ id }) => ids.includes(id));
  return {
    left: open.filter((ask) => !skipped.includes(ask)),
    note:
      skipped.length === 0
        ? undefined
        : `Skipped without an answer: ${skipped.map(asked).join(" · ")}`,
  };
}

/** The questions as an agent's owner reads them where there is no page. */
export function asksText(asks: ReadonlyArray<Ask>): string {
  return asks
    .map(({ question, why, options, pick }, index) =>
      [
        `**${asks.length > 1 ? `${index + 1}. ` : ""}${question}**`,
        ...(why === undefined ? [] : [why]),
        ...options.map(
          ({ label, effect }) =>
            `- ${label}${label === pick ? " (my pick)" : ""}${effect === undefined ? "" : `: ${effect}`}`,
        ),
      ].join("\n"),
    )
    .join("\n\n");
}
