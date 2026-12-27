import { isJsonObject } from "./parse.ts";

/** The parts of an address, with what agents and the owner call them. */
export const ADDRESS_PARTS = {
  street: "street",
  unit: "apartment or unit",
  city: "city",
  region: "state or region",
  postcode: "ZIP or postcode",
  country: "country",
} as const;
export type AddressPart = keyof typeof ADDRESS_PARTS;
export type Address = Partial<Record<AddressPart, string>>;

/** `id` is what a card points to; `name` is the owner's, such as "Home". */
export type SavedAddress = { id: string; name: string; address: Address };

const isAddressPart = (part: string): part is AddressPart => Object.hasOwn(ADDRESS_PARTS, part);

const partsOf = (address: Address): Array<[AddressPart, string]> =>
  Object.keys(ADDRESS_PARTS).flatMap((part) => {
    const value = isAddressPart(part) ? address[part] : undefined;
    return isAddressPart(part) && value !== undefined ? [[part, value]] : [];
  });

/** Reads an address, from a request or as stored, without its empty parts. Throws an Error saying what is wrong. */
export function parseAddress(value: unknown): Address {
  if (!isJsonObject(value)) {
    throw new Error("address is an object");
  }
  const address: Address = {};
  for (const [part, text] of Object.entries(value)) {
    if (!isAddressPart(part) || typeof text !== "string" || /[\r\n]/.test(text)) {
      throw new Error(`address has ${Object.keys(ADDRESS_PARTS).join(", ")}, each one line`);
    }
    if (text.trim() !== "") {
      address[part] = text.trim();
    }
  }
  return address;
}

/** An address in one line, for its owner. */
export function addressLine(address: Address): string {
  return partsOf(address)
    .map(([, value]) => value)
    .join(", ");
}

/** An address for an agent, each part by its name. */
export function addressForForm(address: Address): string {
  return partsOf(address)
    .map(([part, value]) => `${ADDRESS_PARTS[part]}: ${value}`)
    .join("; ");
}

/** The address a card is billed to: the one it points to, or else the default. */
export function billedTo(
  billing: string | undefined,
  addresses: ReadonlyArray<SavedAddress>,
): SavedAddress | undefined {
  return addresses.find(({ id }) => id === billing) ?? addresses[0];
}
