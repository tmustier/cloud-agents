import { head } from "./clip.ts";
import type { JsonObject } from "@earendil-works/pi-durable";
import { isLivePage } from "./live-page.ts";
import { formatError, isJsonObject } from "./parse.ts";
import { picksOf } from "./answered.ts";
import { parseSecretAsk } from "./secret-ask.ts";
import type { SecretAsk } from "./secret-ask.ts";
import { parseConnectAsk } from "./connect-ask.ts";
import type { ConnectAsk } from "./connect-ask.ts";
import { MOST_ANSWERED, parseFillAsk } from "./fill-ask.ts";
import type { FillAsk } from "./fill-ask.ts";

export type Shown = {
  id: string;
  name: string;
  contentType: string;
  size: number;
  width?: number;
  height?: number;
};

export type AskOption = {
  label: string;
  about?: string;
  against?: string;
  effect?: string;
  shows?: Shown;
};

export type Ask = {
  id: string;
  question: string;
  why?: string;
  options: Array<AskOption>;
  pick?: string;
  /** Any number of the options can be chosen; `picks` are those the agent would take. */
  multiple?: true;
  picks?: Array<string>;
  shows?: Shown;
  secret?: SecretAsk;
  connect?: ConnectAsk;
  fill?: FillAsk;
  at: number;
};

export type AskAnswer = { id: string; text: string };

export const QUESTION_CLOSED = "This question is not open any more.";

// agent-default (not a user rule): 2026-12-27 — sizes that a person takes in on a phone.
const MOST = {
  asks: 10,
  options: 5,
  // What a group of checkboxes in Slack holds.
  severalOptions: 10,
  question: 200,
  label: 60,
  about: 160,
  words: 300,
  answer: MOST_ANSWERED,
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
    ["against", MOST.about],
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
  one.against === other.against &&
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
  if (given["multiple"] !== undefined && typeof given["multiple"] !== "boolean") {
    return new Error(`multiple of "${question}" is true or false`);
  }
  const isSeveral = given["multiple"] === true;
  if (isSeveral && listed.length === 0) {
    return new Error(`"${question}" needs options to choose several of`);
  }
  const most = isSeveral ? MOST.severalOptions : MOST.options;
  if (listed.length === 1 || listed.length > most) {
    return new Error(`"${question}" needs 2 to ${most} options, or none`);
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
  if (isSeveral) {
    const picks: unknown = given["picks"] ?? (given["pick"] === undefined ? [] : [given["pick"]]);
    if (
      !Array.isArray(picks) ||
      !picks.every((one) => options.some(({ label }) => label === one))
    ) {
      return new Error(`picks must be a list of labels of the options of "${question}"`);
    }
    ask.multiple = true;
    if (picks.length > 0) {
      ask.picks = options.flatMap(({ label }) => (picks.includes(label) ? [label] : []));
    }
  } else if (given["picks"] !== undefined) {
    return new Error(`"${question}" takes one answer, so it has a pick, or multiple and picks`);
  } else if (given["pick"] !== undefined) {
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
      one.multiple === ask.multiple &&
      JSON.stringify(one.picks) === JSON.stringify(ask.picks) &&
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

export const namedIn = (args: unknown): Array<string> => [
  ...new Set(
    listOf(args).flatMap((question) =>
      [question, ...optionsOf(question)].flatMap((one) => pathOf(one) ?? []),
    ),
  ),
];

export const sharedIn = (args: unknown): Array<string> => [
  ...new Set(
    listOf(args).flatMap((question) => {
      const named = optionsOf(question).flatMap((one) => pathOf(one) ?? []);
      return named.filter((path, index) => named.indexOf(path) !== index);
    }),
  ),
];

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

export function asksText(asks: ReadonlyArray<Ask>): string {
  return asks
    .map(({ question, why, options, pick, picks, multiple, secret, connect, fill }, index) =>
      [
        `**${asks.length > 1 ? `${index + 1}. ` : ""}${question}**`,
        ...(why === undefined ? [] : [why]),
        ...(secret === undefined ? [] : ["Open the conversation to add it there."]),
        ...(connect === undefined ? [] : ["Open the conversation to sign in there."]),
        ...(fill === undefined ? [] : ["Open the conversation to fill it in there."]),
        ...(multiple === true ? ["Choose all that apply."] : []),
        ...options.map(({ label, about, against, effect }) => {
          const words = [
            about,
            against === undefined ? undefined : `Against it: ${against}`,
            effect,
          ]
            .filter((one) => one !== undefined)
            .join(" ");
          return `- ${label}${picksOf({ pick, picks }).includes(label) ? " (my pick)" : ""}${words === "" ? "" : `: ${words}`}`;
        }),
      ].join("\n"),
    )
    .join("\n\n");
}

// Clients read what a closed question showed from this text, so old transcripts keep its format.
export const formatShown = (asks: ReadonlyArray<Ask>): Array<string> =>
  asks.flatMap(({ question, shows, options }) => {
    const shown = options.flatMap((one) =>
      one.shows === undefined ? [] : [{ label: one.label, shows: one.shows }],
    );
    return shows === undefined && shown.length === 0
      ? []
      : [`Shown: ${JSON.stringify({ question, ...(shows && { shows }), options: shown })}`];
  });

export type AskKind = "secret" | "connect" | "fill" | "choice" | "freeform";

export function askKindOf(ask: Ask): AskKind {
  if (ask.secret !== undefined) {
    return "secret";
  }
  if (ask.connect !== undefined) {
    return "connect";
  }
  if (ask.fill !== undefined) {
    return "fill";
  }
  return ask.options.length > 0 ? "choice" : "freeform";
}

export type AskSetState = {
  readonly open: ReadonlyArray<Ask>;
  readonly skipped?: string;
  readonly lastAnswer?: string;
};

export const EMPTY_ASK_SET: AskSetState = { open: [] };

export type AskSetEvent =
  | { readonly kind: "replaced"; readonly asks: ReadonlyArray<Ask> }
  | {
      readonly kind: "answered";
      readonly closed: ReadonlyArray<string>;
      readonly operationId: string;
    }
  | { readonly kind: "skipped"; readonly ids: ReadonlyArray<string> }
  | {
      readonly kind: "connectCompleted";
      readonly connector: string;
      readonly purpose: "agents" | "send";
    }
  | { readonly kind: "aborted" };

export type AskSetTransition = {
  readonly state: AskSetState;
  readonly changed: boolean;
};

export function transitionAskSet(state: AskSetState, event: AskSetEvent): AskSetTransition {
  switch (event.kind) {
    case "replaced":
      return {
        state: {
          open: [...event.asks],
          ...(state.skipped !== undefined && { skipped: state.skipped }),
          ...(state.lastAnswer !== undefined && { lastAnswer: state.lastAnswer }),
        },
        changed: true,
      };
    case "answered": {
      const left = state.open.filter(({ id }) => !event.closed.includes(id));
      return {
        state: { open: left, lastAnswer: event.operationId },
        changed: true,
      };
    }
    case "skipped": {
      const { left, note } = skip(state.open, event.ids);
      if (note === undefined) {
        return { state, changed: false };
      }
      const skipped = [state.skipped, note].filter(Boolean).join("\n");
      return {
        state: {
          open: left,
          skipped,
          ...(state.lastAnswer !== undefined && { lastAnswer: state.lastAnswer }),
        },
        changed: true,
      };
    }
    case "connectCompleted": {
      const left = state.open.filter(
        ({ connect }) =>
          connect?.connector !== event.connector || connect.purpose !== event.purpose,
      );
      if (left.length === state.open.length) {
        return { state, changed: false };
      }
      return {
        state: {
          open: left,
          ...(state.skipped !== undefined && { skipped: state.skipped }),
          ...(state.lastAnswer !== undefined && { lastAnswer: state.lastAnswer }),
        },
        changed: true,
      };
    }
    case "aborted": {
      if (state.open.length === 0 && state.skipped === undefined) {
        return { state, changed: false };
      }
      return {
        state: {
          open: [],
          ...(state.lastAnswer !== undefined && { lastAnswer: state.lastAnswer }),
        },
        changed: true,
      };
    }
  }
}

export type AskDeliveryPlan =
  | { readonly kind: "replay"; readonly operationId: string }
  | { readonly kind: "closed" }
  | { readonly kind: "ready"; readonly text: string; readonly closed: ReadonlyArray<string> };

export function prepareAskDelivery(
  state: AskSetState,
  input: {
    readonly byOwner: boolean;
    readonly id?: string;
    readonly text: string;
    readonly answers?: ReadonlyArray<AskAnswer>;
    readonly suggestedFor?: number;
    readonly outcome?: { readonly through: number; readonly replies: ReadonlyArray<string> };
  },
): AskDeliveryPlan {
  const open = input.byOwner ? state.open : [];
  const settled = input.answers === undefined ? undefined : settle(open, input.answers);
  const stale =
    input.suggestedFor !== undefined &&
    (!input.byOwner ||
      open.length > 0 ||
      input.outcome?.through !== input.suggestedFor ||
      !input.outcome.replies.includes(input.text));
  if (stale || (input.answers !== undefined && settled === undefined)) {
    if (input.id !== undefined && state.lastAnswer === input.id) {
      return { kind: "replay", operationId: input.id };
    }
    return { kind: "closed" };
  }
  const skipped = input.byOwner ? state.skipped : undefined;
  const text = [settled?.text ?? input.text, skipped].filter(Boolean).join("\n\n");
  const closed = (input.answers ?? open).map(({ id }) => id);
  return { kind: "ready", text, closed };
}

const ASK_SET_KEY = "askSet";
const LEGACY_ASK_KEYS = ["asks", "skipped", "lastAnswer"] as const;

type AskSetKv = Pick<SyncKvStorage, "get" | "put" | "delete">;

export function readAskSet(kv: Pick<SyncKvStorage, "get">): AskSetState {
  const stored = kv.get<AskSetState>(ASK_SET_KEY);
  if (stored !== undefined) {
    return stored;
  }
  const open = kv.get<Array<Ask>>("asks") ?? [];
  const skipped = kv.get<string>("skipped");
  const lastAnswer = kv.get<string>("lastAnswer");
  return {
    open,
    ...(skipped !== undefined && { skipped }),
    ...(lastAnswer !== undefined && { lastAnswer }),
  };
}

export function writeAskSet(kv: AskSetKv, state: AskSetState): void {
  if (state.open.length === 0 && state.skipped === undefined && state.lastAnswer === undefined) {
    kv.delete(ASK_SET_KEY);
  } else {
    kv.put(ASK_SET_KEY, state);
  }
  for (const key of LEGACY_ASK_KEYS) {
    if (kv.get(key) !== undefined) {
      kv.delete(key);
    }
  }
}

export function openAsksOf(kv: Pick<SyncKvStorage, "get">): Array<Ask> {
  return [...readAskSet(kv).open];
}

export function applyAskSet(kv: AskSetKv, event: AskSetEvent): AskSetTransition {
  const prev = readAskSet(kv);
  const result = transitionAskSet(prev, event);
  if (result.changed) {
    writeAskSet(kv, result.state);
  }
  return result;
}
