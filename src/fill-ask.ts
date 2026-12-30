import { isJsonObject } from "./parse.ts";
import { siteOf } from "./typed-secrets.ts";

export const FILL_KINDS = ["password", "code", "text"] as const;
export type FillKind = (typeof FILL_KINDS)[number];

export type FillField = {
  label: string;
  kind: FillKind;
  /** What the agent would put there, which only a text has. */
  value?: string;
};

/** What a page wants that only its owner has, for one use there. */
export type FillAsk = { site: string; fields: Array<FillField> };

/** Whether the agent never gets what is entered, but has it typed into the page. */
export const isHidden = ({ kind }: FillField): boolean => kind !== "text";

// agent-default (not a user rule): 2026-12-30 — sizes that a card on a phone holds.
const MOST = { fields: 6, label: 60, value: 300 };

export const FILL_ASK_PARAMETERS = {
  type: "object",
  description:
    "For a page in your sandbox's Chrome that wants what only your owner has, such as a password or the code they were sent: they get a card with a field for each, where their password manager works, and nothing is saved for later. Give the page as `shows`, a screenshot cropped to the form, so that they see it on the card. What they enter in a text comes to you in their answer. A password or a code doesn't: the answer names it, such as once:password, and type_secret types it into the field with the cursor, once, on `site` alone and within 15 minutes. They may answer hours later, when your machine has stopped and the page is gone: open it again first. A schedule whose script runs every 3 minutes keeps the page open meanwhile. Goes without options, pick, secret and connect.",
  required: ["site", "fields"],
  properties: {
    site: {
      type: "string",
      description:
        "The site of the page, as its address shows it, such as accounts.google.com. Your owner sees it.",
    },
    fields: {
      type: "array",
      description: `1 to ${MOST.fields}, in the order of the page.`,
      items: {
        type: "object",
        required: ["label", "kind"],
        properties: {
          label: { type: "string", description: "What the page calls it, such as Password." },
          kind: {
            type: "string",
            enum: [...FILL_KINDS],
            description:
              "password: also for anything else that you are not to see. code: one they get by text message, email or from an app. text: you get what they enter.",
          },
          value: {
            type: "string",
            description:
              "Of a text, what you would put there, for your owner to check instead of typing it, such as their user name or the letters you read in the page's picture.",
          },
        },
      },
    },
  },
} as const;

function readField(value: unknown): FillField {
  const { label, kind, value: prefilled } = isJsonObject(value) ? value : {};
  if (typeof label !== "string" || label.trim() === "" || label.trim().length > MOST.label) {
    throw new Error(`each field needs a label of at most ${MOST.label} characters`);
  }
  const known = FILL_KINDS.find((one) => one === kind);
  if (known === undefined) {
    throw new Error(`a field's kind is ${FILL_KINDS.join(", ")}`);
  }
  const field: FillField = { label: label.trim().replaceAll(/\s+/g, " "), kind: known };
  if (prefilled === undefined) {
    return field;
  }
  if (isHidden(field)) {
    throw new Error(`"${field.label}" is hidden from you, so it has no value`);
  }
  if (typeof prefilled !== "string" || prefilled.length > MOST.value || /[\r\n]/.test(prefilled)) {
    throw new Error(
      `the value of "${field.label}" is one line of at most ${MOST.value} characters`,
    );
  }
  return { ...field, value: prefilled };
}

/** Throws an Error saying what is wrong. */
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
  return { site: host, fields: read };
}

const ONCE = "once:";

/** What an agent calls a value given for one use. No secret's name has a colon. */
export const onceName = (label: string): string =>
  `${ONCE}${label
    .toLowerCase()
    .replaceAll(/[^\p{L}\p{N}]+/gu, "-")
    .replaceAll(/^-|-$/g, "")}`;

export const isOnceName = (name: string): boolean => name.startsWith(ONCE);

export type Given = { site: string; values: Array<{ name: string; value: string }> };

/** Reads what the page sends for one use. Throws an Error that doesn't repeat it. */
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
