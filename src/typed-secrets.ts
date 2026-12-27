/** Secrets the platform types into a web page for an agent, which never reads them. Pure, so tests can use it. */
import { isJsonObject } from "./parse.ts";

export type Card = {
  number: string;
  /** Two digits. */
  month: string;
  /** Four digits. */
  year: string;
  code: string;
  name: string;
};

/** What a typed secret is: a payment card, or one line of text such as a passport number. */
export type TypedForm = "card" | "text";

/** One field of a card, for a form that Chrome can't fill as a whole. */
export const CARD_PARTS = ["number", "expiry", "month", "year", "code", "name"] as const;
export type CardPart = (typeof CARD_PARTS)[number];

export function isCardPart(value: unknown): value is CardPart {
  return CARD_PARTS.some((part) => part === value);
}

/** The parts of a billing address, with what agents and the owner call them. */
export const ADDRESS_PARTS = {
  street: "street",
  unit: "apartment or unit",
  city: "city",
  region: "state or region",
  postcode: "ZIP or postcode",
  country: "country",
} as const;
export type AddressPart = keyof typeof ADDRESS_PARTS;
export type BillingAddress = Partial<Record<AddressPart, string>>;

const isAddressPart = (part: string): part is AddressPart => Object.hasOwn(ADDRESS_PARTS, part);

const addressParts = (address: BillingAddress): Array<[AddressPart, string]> =>
  Object.keys(ADDRESS_PARTS).flatMap((part) => {
    const value = isAddressPart(part) ? address[part] : undefined;
    return isAddressPart(part) && value !== undefined ? [[part, value]] : [];
  });

/** Reads a billing address, from a request or as stored, without its empty parts. Throws an Error saying what is wrong. */
export function parseAddress(value: unknown): BillingAddress {
  // The release of 27 December 2026 stored it as one line.
  const given = typeof value === "string" ? { street: value } : value;
  if (!isJsonObject(given)) {
    throw new Error("address is an object");
  }
  const address: BillingAddress = {};
  for (const [part, text] of Object.entries(given)) {
    if (!isAddressPart(part) || typeof text !== "string" || /[\r\n]/.test(text)) {
      throw new Error(`address has ${Object.keys(ADDRESS_PARTS).join(", ")}, each one line`);
    }
    if (text.trim() !== "") {
      address[part] = text.trim();
    }
  }
  return address;
}

/** An address in one line for its owner; empty when there is none. */
export function addressLine(address: BillingAddress | undefined): string {
  return addressParts(address ?? {})
    .map(([, value]) => value)
    .join(", ");
}

/** An address for an agent, each part by its name. */
export function addressForForm(address: BillingAddress): string {
  return addressParts(address)
    .map(([part, value]) => `${ADDRESS_PARTS[part]}: ${value}`)
    .join("; ");
}

const BRANDS: ReadonlyArray<[RegExp, string]> = [
  [/^4/, "Visa"],
  [/^(?:5[1-5]|2(?:2[2-9]|[3-6]|7[01]|720))/, "Mastercard"],
  [/^3[47]/, "American Express"],
];

function isLuhn(digits: string): boolean {
  const sum = digits
    .split("")
    .toReversed()
    .reduce((total, digit, index) => {
      const doubled = Number(digit) * (index % 2 === 0 ? 1 : 2);
      return total + (doubled > 9 ? doubled - 9 : doubled);
    }, 0);
  return sum % 10 === 0;
}

const text = (value: unknown): string => (typeof value === "string" ? value.trim() : "");

/**
 * Reads a card as the page and the CLI send it, or as stored: JSON with `number`, `expiry` (MM/YY) or `month` and
 * `year`, `code` and `name`. Throws an Error saying what is wrong, without the value.
 */
export function parseCard(value: string): Card {
  let given: unknown;
  try {
    given = JSON.parse(value);
  } catch {
    throw new Error("a card is JSON with number, expiry, code and name");
  }
  if (!isJsonObject(given)) {
    throw new Error("a card is JSON with number, expiry, code and name");
  }
  const number = text(given["number"]).replaceAll(/[\s-]/g, "");
  if (!/^\d{12,19}$/.test(number) || !isLuhn(number)) {
    throw new Error("the card number is mistyped: its check digit does not fit");
  }
  const expiry = /^(\d{1,2})\s*\/\s*(\d{2}|\d{4})$/.exec(text(given["expiry"]));
  const month = (expiry?.[1] ?? text(given["month"])).padStart(2, "0");
  const shortYear = expiry?.[2] ?? text(given["year"]);
  const year = shortYear.length === 2 ? `20${shortYear}` : shortYear;
  if (!/^(?:0[1-9]|1[0-2])$/.test(month) || !/^20\d\d$/.test(year)) {
    throw new Error("the expiry is a month and a year, such as 03/30");
  }
  const code = text(given["code"]);
  if (!/^\d{3,4}$/.test(code)) {
    throw new Error("the security code is three or four digits");
  }
  const name = text(given["name"]);
  if (name === "" || /[\r\n]/.test(name)) {
    throw new Error("the name on the card is missing");
  }
  return { number, month, year, code, name };
}

/** How a card is named without giving it away, such as "Visa ending 4242". */
export function cardLabel({ number }: Card): string {
  const brand = BRANDS.find(([pattern]) => pattern.test(number))?.[1] ?? "Card";
  return `${brand} ending ${number.slice(-4)}`;
}

/** What is typed into one field of a card form. */
function cardPart(card: Card, part: CardPart): string {
  return part === "expiry" ? `${card.month}${card.year.slice(-2)}` : card[part];
}

/** Throws unless `value` is one line. */
export function checkTypedText(value: string): void {
  if (/[\r\n]/.test(value)) {
    throw new Error("text typed into a page is one line");
  }
}

export type TypedSecret = { name: string; form: TypedForm; value: string };

/** What the sandbox is handed to type: a whole card for Chrome to fill a payment form with, or the text of one field. */
export type ToType = { card: Card } | { text: string };

/** What typing `secret` takes, or of a card only its `part`. Throws an Error when the two don't go together. */
export function toType({ form, value }: TypedSecret, part: CardPart | undefined): ToType {
  if (form === "text") {
    if (part !== undefined) {
      throw new Error("only a card has parts");
    }
    return { text: value };
  }
  const card = parseCard(value);
  return part === undefined ? { card } : { text: cardPart(card, part) };
}

const escaped = (value: string): string => value.replaceAll(/[.*+?^${}()|[\]\\]/g, String.raw`\$&`);

// agent-default (not a user rule): 2026-12-27 — a shorter value is replaced only where it stands alone at the end of a
// line, as in a page snapshot, or other numbers and words would be struck out by chance.
const LONG_ENOUGH = 6;

function without(output: string, value: string, name: string, pattern?: RegExp): string {
  if (value === "") {
    return output;
  }
  const said = `[${name}]`;
  if (value.length >= LONG_ENOUGH) {
    return output.replaceAll(pattern ?? new RegExp(escaped(value), "g"), said);
  }
  return output.replaceAll(
    new RegExp(String.raw`(?<![\w.,-])${escaped(value)}(?=["']?[ \t]*$)`, "gm"),
    said,
  );
}

/** `output` with the values of `secrets` struck out, however a page spaced the digits of a card. */
export function withoutTyped(output: string, secrets: ReadonlyArray<TypedSecret>): string {
  return secrets.reduce((cleaned, { name, form, value }) => {
    if (form === "text") {
      return without(cleaned, value, name);
    }
    let card: Card;
    try {
      card = parseCard(value);
    } catch {
      return cleaned;
    }
    const spaced = new RegExp(card.number.split("").join("[ -]?"), "g");
    return without(
      without(cleaned, card.number, `${name} number`, spaced),
      card.code,
      `${name} security code`,
    );
  }, output);
}

/** The name of the tool an agent types a secret with. */
export const TYPE_SECRET = "type_secret";

export type Typing = { secret: string; site: string; part?: CardPart };

/** Reads the arguments of `type_secret`: an Error says what is wrong with them. */
export function parseTyping(args: unknown): Typing | Error {
  if (!isJsonObject(args)) {
    return new Error("Give secret, site and reason.");
  }
  const { secret, site, part, reason } = args;
  if (typeof secret !== "string" || secret === "") {
    return new Error("Give the name of the secret to type.");
  }
  if (typeof reason !== "string" || reason.trim() === "") {
    return new Error(
      "Say in reason what your owner is approving: what is paid or sent, to whom and how much.",
    );
  }
  const host = typeof site === "string" ? hostOf(site) : undefined;
  if (host === undefined) {
    return new Error("Give the site of the page that holds the form, such as www.example.com.");
  }
  if (part !== undefined && !isCardPart(part)) {
    return new Error(`part is one of ${CARD_PARTS.join(", ")}.`);
  }
  return { secret, site: host, ...(part !== undefined && { part }) };
}

function hostOf(site: string): string | undefined {
  const address = site.trim();
  try {
    const { hostname } = new URL(
      /^[a-z][a-z\d+.-]*:\/\//i.test(address) ? address : `https://${address}`,
    );
    return hostname === "" ? undefined : hostname;
  } catch {
    return undefined;
  }
}
