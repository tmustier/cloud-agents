export type PhoneForms = {
  number: string;
  international: string;
  code: string;
  withoutCode: string;
  national: string;
  country?: { code: string; name: string };
};

let countries: Intl.DisplayNames | undefined;

/**
 * The library and its tables of every country's numbers, 125 KB of the build, load when a number is first read: only
 * the owner's details need them.
 */
export async function phoneForms(text: string): Promise<PhoneForms> {
  const given = text.trim().replace(/^00/, "+");
  if (!given.startsWith("+")) {
    throw new Error("start the phone number with + and its country code, such as +44 or +1");
  }
  const { parsePhoneNumberFromString } = await import("libphonenumber-js");
  const phone = parsePhoneNumberFromString(given);
  countries ??= new Intl.DisplayNames(["en"], { type: "region" });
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
