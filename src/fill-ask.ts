import { isJsonObject } from "./parse.ts";
import { siteOf } from "./typed-secrets.ts";

const FILL_KINDS = ["password", "code", "text", "select", "multi_select"] as const;

export type FillField =
  | { label: string; kind: "password" | "code" }
  | { label: string; kind: "text"; value?: string | undefined }
  | {
      label: string;
      kind: "select";
      options: ReadonlyArray<string>;
      other?: boolean | undefined;
      value?: string | undefined;
    }
  | {
      label: string;
      kind: "multi_select";
      options: ReadonlyArray<string>;
      other?: boolean | undefined;
      values?: ReadonlyArray<string> | undefined;
    };

export type FillAsk = { site: string; fields: Array<FillField> };

export const isHidden = ({ kind }: FillField): boolean => kind === "password" || kind === "code";

/** `other` is there once the owner chose to answer a field with options in their own words. */
export type Entered = { chosen: ReadonlyArray<string>; other?: string | undefined };

/** What the agent would put in a field: one thing, or any number for `multi_select`. */
export function suggestedIn(field: FillField): Entered {
  if (field.kind === "multi_select") {
    return { chosen: field.values ?? [] };
  }
  const isOpen = field.kind === "text" || field.kind === "select";
  return { chosen: isOpen && field.value ? [field.value] : [] };
}

/** Nothing chosen answers a `multi_select`, as with the checkboxes of a page. */
export const isFilled = ({ kind }: FillField, { chosen, other }: Entered): boolean =>
  other === undefined
    ? kind === "multi_select" || chosen.some((one) => one.trim() !== "")
    : other.trim() !== "";

/** A field's line in the answer that the agent reads. */
export function filledLine(field: FillField, { chosen, other }: Entered): string {
  const { label } = field;
  if (isHidden(field)) {
    return `${label}: given for one use as ${onceName(label)}`;
  }
  const said = [
    ...chosen.map((one) => one.trim()),
    ...(other === undefined ? [] : [`other: ${other.trim()}`]),
  ];
  return `${label}: ${said.length === 0 ? "none chosen" : said.join("; ")}`;
}

// agent-default (not a user rule): 2026-12-27 — what one answer to a question holds.
export const MOST_ANSWERED = 4000;

// agent-default (not a user rule): 2026-12-30 — sizes that a card on a phone holds.
const MOST = { fields: 6, label: 160, value: 300 };

export const FILL_ASK_PARAMETERS = {
  type: "object",
  description:
    "For a page in your sandbox's Chrome that wants what only your owner has, such as a password or a code they were sent: they fill in a card with a field for each, where their password manager works, and nothing is kept. Give a screenshot cropped to the form as `shows`. A text or a choice comes to you in their answer; a password or code doesn't: the answer names it, such as once:password, for type_secret to type into the field with the cursor, once, on `site`, within 15 minutes. If they answer late and the page is gone, open it again first; a schedule whose script runs every 3 minutes keeps it open. Without options, pick, secret and connect.",
  required: ["site", "fields"],
  properties: {
    site: {
      type: "string",
      description: "The page's site, as its address shows it, such as accounts.google.com.",
    },
    fields: {
      type: "array",
      description: `1 to ${MOST.fields}, in the order of the page.`,
      items: {
        type: "object",
        required: ["label", "kind"],
        properties: {
          label: {
            type: "string",
            description: `What the page calls it, such as Password. At most ${MOST.label} characters.`,
          },
          kind: {
            type: "string",
            enum: [...FILL_KINDS],
            description:
              "password: also anything else you are not to see. code: one sent by text message, email or an app. text: you get what they enter. select: they choose one of `options`. multi_select: any number of them, also none. Where the page has radio buttons, a menu, checkboxes or a yes or no, a choice saves them the typing.",
          },
          options: {
            type: "array",
            description:
              "Of a select or multi_select: all that the page offers, in its words and order, such as Yes and No.",
            items: { type: "string" },
          },
          other: {
            type: "boolean",
            description:
              "Of a select or multi_select: true where the page also takes an answer that isn't among its options, such as in a field beside Other. Your owner then gets an Other… of their own to write in, so leave Other out of `options`.",
          },
          value: {
            type: "string",
            description:
              "Of a text or select, what you would put there, for your owner to check, such as their user name, the letters in the page's picture or one of the options.",
          },
          values: {
            type: "array",
            description:
              "Of a multi_select, the options you would choose, for your owner to check.",
            items: { type: "string" },
          },
        },
      },
    },
  },
} as const;

const oneLine = (value: string): string => value.trim().replaceAll(/\s+/g, " ");

// The card adds an Other… to write in, so that of the page would be there twice.
const IS_OTHER = /^other\W*(?:\(?please (?:specify|state)\W*)?$/i;

function readChoices(value: unknown, label: string, other: boolean): Array<string> {
  const listed: ReadonlyArray<unknown> = Array.isArray(value) ? value : [];
  const offered = listed.filter(
    (one) => !(other && typeof one === "string" && IS_OTHER.test(one.trim())),
  );
  if (offered.length === 0) {
    throw new Error(`"${label}" needs options to choose from`);
  }
  const options = offered.map((one) => {
    if (typeof one !== "string" || one.trim() === "" || one.length > MOST.value) {
      throw new Error(`each option of "${label}" is a text of at most ${MOST.value} characters`);
    }
    return oneLine(one);
  });
  if (new Set(options).size < options.length) {
    throw new Error(`the options of "${label}" need to differ`);
  }
  return options;
}

function readField(given: unknown): FillField {
  const { label: named, kind, options, other, value, values } = isJsonObject(given) ? given : {};
  if (typeof named !== "string" || named.trim() === "" || named.trim().length > MOST.label) {
    throw new Error(`each field needs a label of at most ${MOST.label} characters`);
  }
  const label = oneLine(named);
  const known = FILL_KINDS.find((one) => one === kind);
  if (known === undefined) {
    throw new Error(`a field's kind is ${FILL_KINDS.join(", ")}`);
  }
  if (known !== "multi_select" && values !== undefined) {
    throw new Error(`"${label}" is no multi_select, so it has no values`);
  }
  if (other !== undefined && typeof other !== "boolean") {
    throw new Error(`other of "${label}" is true or false`);
  }
  if (known === "select" || known === "multi_select") {
    const hasOther = other === true;
    const choices = readChoices(options, label, hasOther);
    const choiceOf = (one: unknown): string => {
      const choice =
        typeof one === "string" ? choices.find((option) => option === oneLine(one)) : undefined;
      if (choice === undefined) {
        throw new Error(`what you would choose for "${label}" has to be one of its options`);
      }
      return choice;
    };
    if (known === "select") {
      return {
        label,
        kind: known,
        options: choices,
        ...(hasOther && { other: true }),
        ...(value !== undefined && { value: choiceOf(value) }),
      };
    }
    if (value !== undefined || (values !== undefined && !Array.isArray(values))) {
      throw new Error(`"${label}" is a multi_select, so what you would choose is a list, values`);
    }
    const chosen = new Set((values ?? []).map(choiceOf));
    return {
      label,
      kind: known,
      options: choices,
      ...(hasOther && { other: true }),
      ...(chosen.size > 0 && { values: choices.filter((one) => chosen.has(one)) }),
    };
  }
  if (options !== undefined || other === true) {
    throw new Error(`"${label}" has options, so its kind is select or multi_select`);
  }
  if (value === undefined) {
    return { label, kind: known };
  }
  if (known !== "text") {
    throw new Error(`"${label}" is hidden from you, so it has no value`);
  }
  if (typeof value !== "string" || value.length > MOST.value || /[\r\n]/.test(value)) {
    throw new Error(`the value of "${label}" is one line of at most ${MOST.value} characters`);
  }
  return { label, kind: known, value };
}

const LONGEST_TEXT = "x".repeat(MOST.value);

function longestEntry(field: FillField): Entered {
  if (field.kind === "multi_select") {
    return { chosen: field.options, ...(field.other && { other: LONGEST_TEXT }) };
  }
  if (field.kind === "select" && !field.other) {
    return { chosen: field.options.toSorted((a, b) => b.length - a.length).slice(0, 1) };
  }
  return field.kind === "select" ? { chosen: [], other: LONGEST_TEXT } : { chosen: [LONGEST_TEXT] };
}

export function parseFillAsk(value: unknown): FillAsk {
  const { site, fields } = isJsonObject(value) ? value : {};
  const host = typeof site === "string" ? siteOf(site) : undefined;
  if (host === undefined) {
    throw new Error("fill needs the site of the page, such as accounts.google.com");
  }
  if (!Array.isArray(fields) || fields.length === 0 || fields.length > MOST.fields) {
    throw new Error(`fill has 1 to ${MOST.fields} fields`);
  }
  const read = fields.map(readField);
  const names = read.map(({ label }) => onceName(label));
  if (new Set(names).size < names.length) {
    throw new Error("the fields of fill need labels that differ");
  }
  const longest = read.map((field) => filledLine(field, longestEntry(field))).join("\n");
  if (longest.length > MOST_ANSWERED) {
    throw new Error(
      `the options of fill are too long: with all of a multi_select chosen, the answer has to fit ${MOST_ANSWERED} characters`,
    );
  }
  return { site: host, fields: read };
}

const ONCE = "once:";

export const onceName = (label: string): string =>
  `${ONCE}${label
    .toLowerCase()
    .replaceAll(/[^\p{L}\p{N}]+/gu, "-")
    .replaceAll(/^-|-$/g, "")}`;

export const isOnceName = (name: string): boolean => name.startsWith(ONCE);

export type Given = { site: string; values: Array<{ name: string; value: string }> };

export function parseGiven(value: unknown): Given {
  const { site, values } = isJsonObject(value) ? value : {};
  const host = typeof site === "string" ? siteOf(site) : undefined;
  if (
    host === undefined ||
    !Array.isArray(values) ||
    values.length === 0 ||
    values.length > MOST.fields
  ) {
    throw new Error("site and values are required");
  }
  return {
    site: host,
    values: values.map((one: unknown) => {
      const { name, value: text } = isJsonObject(one) ? one : {};
      if (typeof name !== "string" || !isOnceName(name) || name.length > MOST.value) {
        throw new Error("each value has a name such as once:password");
      }
      if (
        typeof text !== "string" ||
        text === "" ||
        text.length > MOST.value ||
        /[\r\n]/.test(text)
      ) {
        throw new Error(`what goes into a page is one line of at most ${MOST.value} characters`);
      }
      return { name, value: text };
    }),
  };
}
