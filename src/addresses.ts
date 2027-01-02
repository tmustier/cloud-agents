import { isJsonObject } from "./parse.ts";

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

export type SavedAddress = { id: string; name: string; address: Address };

const isAddressPart = (part: string): part is AddressPart => Object.hasOwn(ADDRESS_PARTS, part);

const partsOf = (address: Address): Array<[AddressPart, string]> =>
  Object.keys(ADDRESS_PARTS).flatMap((part) => {
    const value = isAddressPart(part) ? address[part] : undefined;
    return isAddressPart(part) && value !== undefined ? [[part, value]] : [];
  });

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

export function addressLine(address: Address): string {
  return partsOf(address)
    .map(([, value]) => value)
    .join(", ");
}

export function addressForForm(address: Address): string {
  return partsOf(address)
    .map(([part, value]) => `${ADDRESS_PARTS[part]}: ${value}`)
    .join("; ");
}

export function billedTo(
  billing: string | undefined,
  addresses: ReadonlyArray<SavedAddress>,
): SavedAddress | undefined {
  return addresses.find(({ id }) => id === billing) ?? addresses[0];
}
