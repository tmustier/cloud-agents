import { parsePhoneNumberFromString } from "libphonenumber-js";

/** A phone number in each form that a website may ask for. */
export type PhoneForms = {
  /** `+442079460123`: how it is stored. */
  number: string;
  /** `+44 20 7946 0123` */
  international: string;
  /** `+44` */
  code: string;
  /** `2079460123`: what goes beside a menu of country codes. */
  withoutCode: string;
  /** `020 7946 0123`: as people write it inside the country. */
  national: string;
  /** `GB`, and its name; not known for every number. */
  country?: { code: string; name: string };
};

const countries = new Intl.DisplayNames(["en"], { type: "region" });

/** Reads a phone number with its country code. Throws an Error saying what is wrong, without the number. */
export function phoneForms(text: string): PhoneForms {
  const given = text.trim().replace(/^00/, "+");
  if (!given.startsWith("+")) {
    throw new Error("start the phone number with + and its country code, such as +44 or +1");
  }
  const phone = parsePhoneNumberFromString(given);
  if (phone === undefined || !phone.isPossible()) {
    throw new Error("the phone number has too few or too many digits for its country");
  }
  return {
    number: phone.number,
    international: phone.formatInternational(),
    code: `+${phone.countryCallingCode}`,
    withoutCode: phone.nationalNumber,
    national: phone.formatNational(),
    ...(phone.country !== undefined && {
      country: { code: phone.country, name: countries.of(phone.country) ?? phone.country },
    }),
  };
}
