import { parsePhoneNumberFromString } from "libphonenumber-js";

export type PhoneForms = {
  number: string;
  international: string;
  code: string;
  withoutCode: string;
  national: string;
  country?: { code: string; name: string };
};

const countries = new Intl.DisplayNames(["en"], { type: "region" });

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
