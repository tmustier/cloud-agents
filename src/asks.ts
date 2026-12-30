import { head } from "./clip.ts";
import type { JsonObject } from "@earendil-works/pi-durable";
import { isLivePage } from "./live-page.ts";
import { formatError, isJsonObject } from "./parse.ts";
import { parseSecretAsk } from "./secret-ask.ts";
import type { SecretAsk } from "./secret-ask.ts";
import { parseConnectAsk } from "./connect-ask.ts";
import type { ConnectAsk } from "./connect-ask.ts";
import { parseFillAsk } from "./fill-ask.ts";
import type { FillAsk } from "./fill-ask.ts";

/** A picture or a web page that shows what a question or an option is about. */
export type Shown = {
  id: string;
  name: string;
  contentType: string;
  size: number;
  /** Of a picture, in pixels. */
  width?: number;
  height?: number;
};

export type AskOption = {
  label: string;
  /** What it is like, for one that is weighed against the others. */
  about?: string;
  /** What picking it sets off. */
  effect?: string;
  shows?: Shown;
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
  shows?: Shown;
  /** The secret it asks for, which its owner fills in on a form in place of options. */
  secret?: SecretAsk;
  /** The sign-in it asks for, which its owner does from a card in place of options. */
  connect?: ConnectAsk;
  /** What a page wants of its owner, who enters it on a card in place of options. */
  fill?: FillAsk;
  at: number;
};

export type AskAnswer = { id: string; text: string };

export const QUESTION_CLOSED = "This question is not open any more.";

// agent-default (not a user rule): 2026-12-27 — sizes that a person takes in on a phone.
const MOST = {
  asks: 10,
  options: 5,
  question: 200,
  label: 60,
  about: 160,
  words: 300,
  answer: 4000,
};

type Files = ReadonlyMap<string, Shown>;
const NO_FILES: Files = new Map();

function line(value: unknown, most: number, name: string): string | Error {
  if (typeof value !== "string" || value.trim() === "") {
    return new Error(`${name} is missing`);
  }
  const said = value.trim();
  return said.length > most
    ? new Error(`${name} is longer than ${most} characters: "${head(said, 40)}…"`)
    : said;
}

const pathOf = (value: unknown): string | undefined => {
  const shows = isJsonObject(value) ? value["shows"] : undefined;
  return typeof shows === "string" && shows.trim() !== "" ? shows.trim() : undefined;
};

const shownIn = (value: unknown, files: Files): { shows?: Shown } => {
  const shows = files.get(pathOf(value) ?? "");
  return shows === undefined ? {} : { shows };
};

function readOption(value: unknown, files: Files): AskOption | Error {
  const given: JsonObject = isJsonObject(value) ? value : { label: "" };
  const label = line(given["label"], MOST.label, "An option's label");
  if (label instanceof Error) {
    return label;
  }
  const option: AskOption = { label, ...shownIn(value, files) };
  for (const [name, most] of [
    ["about", MOST.about],
    ["effect", MOST.words],
  ] as const) {
    if (given[name] !== undefined) {
      const words = line(given[name], most, `An option's ${name}`);
      if (words instanceof Error) {
        return words;
      }
      option[name] = words;
    }
  }
  return option;
}

const isSameOption = (one: AskOption | undefined, other: AskOption) =>
  one !== undefined &&
  one.label === other.label &&
  one.about === other.about &&
  one.effect === other.effect &&
  one.shows?.id === other.shows?.id;

function readAsk(
  value: unknown,
  before: ReadonlyArray<Ask>,
  now: number,
  files: Files,
): Ask | Error {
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
    const option = readOption(one, files);
    if (option instanceof Error) {
      return option;
    }
    if (options.some(({ label }) => label === option.label)) {
      return new Error(`"${question}" has the option "${option.label}" twice`);
    }
    options.push(option);
  }
  const ask: Ask = {
    id: crypto.randomUUID(),
    question,
    options,
    ...shownIn(value, files),
    at: now,
  };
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
  if (given["secret"] !== undefined) {
    if (["options", "pick", "shows"].some((name) => given[name] !== undefined)) {
      return new Error(`"${question}" asks for a secret, so it has no options, pick or shows`);
    }
    try {
      ask.secret = parseSecretAsk(given["secret"]);
    } catch (error) {
      return new Error(`"${question}": ${formatError(error)}`);
    }
  }
  if (given["connect"] !== undefined) {
    if (["options", "pick", "shows", "secret"].some((name) => given[name] !== undefined)) {
      return new Error(
        `"${question}" asks for a sign-in, so it has no options, pick, shows or secret`,
      );
    }
    try {
      ask.connect = parseConnectAsk(given["connect"]);
    } catch (error) {
      return new Error(`"${question}": ${formatError(error)}`);
    }
  }
  if (given["fill"] !== undefined) {
    if (["options", "pick", "secret", "connect"].some((name) => given[name] !== undefined)) {
      return new Error(
        `"${question}" asks to fill in a page, so it has no options, pick, secret or connect`,
      );
    }
    try {
      ask.fill = parseFillAsk(given["fill"]);
    } catch (error) {
      return new Error(`"${question}": ${formatError(error)}`);
    }
  }
  const same = before.find(
    (one) =>
      one.question === question &&
      one.why === ask.why &&
      one.pick === ask.pick &&
      one.shows?.id === ask.shows?.id &&
      JSON.stringify(one.secret) === JSON.stringify(ask.secret) &&
      JSON.stringify(one.fill) === JSON.stringify(ask.fill) &&
      one.connect?.connector === ask.connect?.connector &&
      one.connect?.purpose === ask.connect?.purpose &&
      one.options.length === options.length &&
      options.every((option, index) => isSameOption(one.options[index], option)),
  );
  return same === undefined ? ask : { ...ask, id: same.id };
}

const listOf = (args: unknown): ReadonlyArray<unknown> => {
  const listed = isJsonObject(args) ? args["questions"] : undefined;
  return Array.isArray(listed) ? listed : [];
};

const optionsOf = (question: unknown): ReadonlyArray<unknown> => {
  const listed = isJsonObject(question) ? question["options"] : undefined;
  return Array.isArray(listed) ? listed : [];
};

/** What the arguments of `ask_owner` name to show, each a path on the agent's machine or the id of a file it sent. */
export const namedIn = (args: unknown): Array<string> => [
  ...new Set(
    listOf(args).flatMap((question) =>
      [question, ...optionsOf(question)].flatMap((one) => pathOf(one) ?? []),
    ),
  ),
];

/** Those pages that several options of one question show, which have to be told which option is looked at. */
export const sharedIn = (args: unknown): Array<string> => [
  ...new Set(
    listOf(args).flatMap((question) => {
      const named = optionsOf(question).flatMap((one) => pathOf(one) ?? []);
      return named.filter((path, index) => named.indexOf(path) !== index);
    }),
  ),
];

/** Why a file can't be shown with a question; undefined when it can. */
export function unshowable(
  { name, contentType }: Pick<Shown, "name" | "contentType">,
  text: string | undefined,
): string | undefined {
  if (/^image\/(?:png|jpeg|gif|webp)$/.test(contentType)) {
    return undefined;
  }
  if (!isLivePage(contentType)) {
    return `${name} is neither a picture (png, jpg, webp, gif) nor a page (html)`;
  }
  return text === undefined || text.includes("onShow")
    ? undefined
    : `${name} is shown by several options, so it needs \`pi.onShow((label) => …)\` to draw the one that is looked at`;
}

/**
 * Reads the arguments of `ask_owner`: all that is asked from now on, in place of the questions open `before`, with the
 * `files` they show by what they are named there.
 */
export function readAsks(
  args: unknown,
  before: ReadonlyArray<Ask>,
  now: number,
  files: Files = NO_FILES,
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
    const ask = readAsk(value, before, now, files);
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
    if (answer === undefined) {
      return [];
    }
    const question = ask.question.replaceAll("\n", "\n│ ");
    const reply = answer.text.replaceAll(/\n(?=\n|│ )/g, "\n│ ");
    return [`${question}\n→ ${reply}`];
  });
  if (answered.length === 0 || answered.length !== answers.length) {
    return undefined;
  }
  const left = open.filter(({ id }) => answers.every((answer) => answer.id !== id));
  const rest = left.length === 0 ? [] : [`Not answered yet: ${left.map(asked).join(" · ")}`];
  return { text: [...answered, ...rest].join("\n\n"), left };
}

const asked = ({ question }: Ask) => question.replaceAll("\n", " ");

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
    .map(({ question, why, options, pick, secret, connect, fill }, index) =>
      [
        `**${asks.length > 1 ? `${index + 1}. ` : ""}${question}**`,
        ...(why === undefined ? [] : [why]),
        ...(secret === undefined ? [] : ["Open the conversation to add it there."]),
        ...(connect === undefined ? [] : ["Open the conversation to sign in there."]),
        ...(fill === undefined ? [] : ["Open the conversation to fill it in there."]),
        ...options.map(({ label, about, effect }) => {
          const words = [about, effect].filter((one) => one !== undefined).join(" ");
          return `- ${label}${label === pick ? " (my pick)" : ""}${words === "" ? "" : `: ${words}`}`;
        }),
      ].join("\n"),
    )
    .join("\n\n");
}

/**
 * What `ask_owner` adds to its answer for each question that shows something. Clients read from it what a question
 * showed once it is closed, so old transcripts keep this form.
 */
export const formatShown = (asks: ReadonlyArray<Ask>): Array<string> =>
  asks.flatMap(({ question, shows, options }) => {
    const shown = options.flatMap((one) =>
      one.shows === undefined ? [] : [{ label: one.label, shows: one.shows }],
    );
    return shows === undefined && shown.length === 0
      ? []
      : [`Shown: ${JSON.stringify({ question, ...(shows && { shows }), options: shown })}`];
  });
