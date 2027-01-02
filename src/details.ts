import { addressForForm, billedTo, parseAddress } from "./addresses";
import type { SavedAddress } from "./addresses";
import { MAX_OWN_NAMES, ownNames } from "./dictation-names";
import { isJsonObject } from "./parse";
import { phoneForms } from "./phone";
import type { PhoneForms } from "./phone";

export type Details = {
  addresses: Array<SavedAddress>;
  phone?: string;
  email?: string;
  /** What dictation spells as written here, separated by commas. */
  names?: string;
};

export type ShownDetails = Omit<Details, "phone"> & { phone?: PhoneForms };

const line = (value: unknown): string | undefined =>
  typeof value === "string" && value.trim() !== "" && !/[\r\n]/.test(value)
    ? value.trim()
    : undefined;

function parseSaved(value: unknown): SavedAddress {
  const id = isJsonObject(value) ? line(value["id"]) : undefined;
  const name = isJsonObject(value) ? line(value["name"]) : undefined;
  if (!isJsonObject(value) || id === undefined || name === undefined) {
    throw new Error("an address has an id, a name and an address");
  }
  const address = parseAddress(value["address"]);
  if (Object.keys(address).length === 0) {
    throw new Error(`the address ${name} is empty`);
  }
  return { id, name, address };
}

/** The phone number that a change sets, in the one form that is kept, or an error for one that can't be a number. */
export async function phoneIn(change: unknown): Promise<string | undefined> {
  const phone = isJsonObject(change) ? change["phone"] : undefined;
  return typeof phone === "string" && phone !== "" ? (await phoneForms(phone)).number : undefined;
}

export async function changedDetails(before: Details, change: unknown): Promise<Details> {
  return appliedDetails(before, change, await phoneIn(change));
}

/** `before` after a change, whose phone number is kept as `phoneIn` read it. */
export function appliedDetails(before: Details, change: unknown, read?: string): Details {
  if (!isJsonObject(change)) {
    throw new Error("expected a JSON object");
  }
  const { addresses, phone, email, names, ...others } = change;
  const [other] = Object.keys(others);
  if (other !== undefined) {
    throw new Error(`${other} is not one of the details: addresses, phone, email and names`);
  }
  const after = { ...before };
  if (addresses !== undefined) {
    if (!Array.isArray(addresses)) {
      throw new Error("addresses is a list");
    }
    after.addresses = addresses.map(parseSaved);
    if (new Set(after.addresses.map(({ id }) => id)).size < after.addresses.length) {
      throw new Error("two addresses have the same id");
    }
  }
  if (phone === "") {
    delete after.phone;
  } else if (phone !== undefined) {
    if (typeof phone !== "string") {
      throw new Error("phone is a phone number");
    }
    after.phone = read ?? phone;
  }
  if (email === "") {
    delete after.email;
  } else if (email !== undefined) {
    const address = line(email);
    if (address === undefined || !/^[^\s@]+@[^\s@]+$/.test(address)) {
      throw new Error("the email address is mistyped");
    }
    after.email = address;
  }
  if (names !== undefined) {
    if (typeof names !== "string") {
      throw new Error("names is text");
    }
    const own = ownNames(names).join(", ");
    if (own.length > MAX_OWN_NAMES) {
      throw new Error(
        `dictation takes up to ${MAX_OWN_NAMES} characters of names; these have ${own.length}`,
      );
    }
    if (own === "") {
      delete after.names;
    } else {
      after.names = own;
    }
  }
  return after;
}

export async function shownDetails({ phone, ...details }: Details): Promise<ShownDetails> {
  return { ...details, ...(phone !== undefined && { phone: await phoneForms(phone) }) };
}

const ADDED_IN = "Your details in the page's Settings";

function phoneText(phone: PhoneForms): string {
  const country =
    phone.country === undefined ? "" : `country ${phone.country.name} (${phone.country.code}); `;
  return [
    `Phone: ${phone.international}`,
    `As a form may want it: ${country}country code ${phone.code}; without the country code ${phone.withoutCode}; as written inside the country ${phone.national}; all together ${phone.number}.`,
    `Beside a menu of countries or codes, pick that first and enter the number without the code. Look at what the form made of it before you go on.`,
  ].join("\n");
}

export async function detailsText(
  details: Details,
  cards: ReadonlyArray<{ name: string; billing?: string }>,
): Promise<string> {
  const { addresses, phone, email } = await shownDetails(details);
  const saved = addresses.map(({ id, name, address }, at) => {
    const billed = cards.flatMap((card) =>
      billedTo(card.billing, addresses)?.id === id ? [card.name] : [],
    );
    const roles = [
      ...(at === 0 ? ["the default"] : []),
      ...(billed.length > 0 ? [`billing address of ${billed.join(" and ")}`] : []),
    ];
    return `- ${name}${roles.length === 0 ? "" : ` (${roles.join("; ")})`}: ${addressForForm(address)}`;
  });
  const missing = [
    ...(saved.length === 0 ? ["address"] : []),
    ...(phone === undefined ? ["phone number"] : []),
    ...(email === undefined ? ["email address"] : []),
  ];
  return [
    ...(saved.length === 0 ? [] : ["Addresses:", ...saved]),
    ...(phone === undefined ? [] : [phoneText(phone)]),
    ...(email === undefined ? [] : [`Email: ${email}`]),
    ...(missing.length === 0
      ? []
      : [`Your owner has stored no ${missing.join(", no ")}. They can under ${ADDED_IN}.`]),
  ].join("\n");
}
