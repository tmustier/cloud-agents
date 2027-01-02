import { describe, expect, it } from "vite-plus/test";
import { DetailsStore } from "../src/details-store.ts";
import { changedDetails, detailsText } from "../src/details.ts";
import { phoneForms } from "../src/phone.ts";
import { SecretStore } from "../src/secret-store.ts";
import { nodeSql } from "./node-sql.ts";

const HOME = { id: "h", name: "Home", address: { street: "1 Main St", city: "New York" } };
const OFFICE = { id: "o", name: "Office", address: { street: "2 High St", city: "London" } };

/** Stands in for a platform object with only the parts used here. */
function fake<T>(parts: unknown): T {
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the point of a fake.
  return parts as T;
}

describe("a phone number", () => {
  it("is given in each form a website may want", async () => {
    expect(await phoneForms(" +44 (0)20 7946 0123 ")).toEqual({
      number: "+442079460123",
      international: "+44 20 7946 0123",
      code: "+44",
      withoutCode: "2079460123",
      national: "020 7946 0123",
      country: { code: "GB", name: "United Kingdom" },
    });
    expect(await phoneForms("001 213-373-4253")).toMatchObject({
      code: "+1",
      withoutCode: "2133734253",
      national: "(213) 373-4253",
      country: { code: "US" },
    });
    // An Italian number keeps its zero after the country code.
    expect(await phoneForms("+39 06 1234 5678")).toMatchObject({ withoutCode: "0612345678" });
  });

  it("needs its country code and a length its country has, and a refusal does not repeat it", async () => {
    await expect(phoneForms("07700 900123")).rejects.toThrow("country code");
    await expect(phoneForms("+44 123")).rejects.toThrow(
      /^the phone number has too few or too many digits/,
    );
    await expect(phoneForms("+44 7700 900123 456789")).rejects.toThrow("too many digits");
  });
});

describe("an owner's details", () => {
  it("change one at a time, and an empty one goes", async () => {
    let details = await changedDetails({ addresses: [] }, { phone: "+1 213 373 4253" });
    details = await changedDetails(details, { email: " ada@example.com " });
    details = await changedDetails(details, { addresses: [HOME, OFFICE] });
    expect(details).toEqual({
      phone: "+12133734253",
      email: "ada@example.com",
      addresses: [HOME, OFFICE],
    });
    details = await changedDetails(details, { names: " agy,Masha\nagy " });
    expect(details.names).toBe("agy, Masha");
    expect(await changedDetails(details, { phone: "", email: "", names: " " })).toEqual({
      addresses: [HOME, OFFICE],
    });
  });

  it("are refused when they could not be used", async () => {
    for (const [change, problem] of [
      [{ email: "ada" }, "mistyped"],
      [{ phone: 44 }, "phone number"],
      [{ names: "x".repeat(401) }, "up to 400 characters"],
      [{ name: "Ada" }, "name is not one of the details"],
      [{ addresses: [HOME, HOME] }, "same id"],
      [{ addresses: [{ ...HOME, address: { street: " " } }] }, "Home is empty"],
      [{ addresses: [{ ...HOME, address: { town: "York" } }] }, "street, unit, city"],
      [{ addresses: [{ address: HOME.address }] }, "a name"],
    ] as const) {
      await expect(changedDetails({ addresses: [] }, change)).rejects.toThrow(problem);
    }
  });

  it("tell an agent the default address, and what each card is billed to", async () => {
    const told = await detailsText({ addresses: [HOME, OFFICE], phone: "+442079460123" }, [
      { name: "VISA" },
      { name: "WORK", billing: "o" },
      { name: "OLD", billing: "gone" },
    ]);
    expect(told).toContain(
      "- Home (the default; billing address of VISA and OLD): street: 1 Main St; city: New York",
    );
    expect(told).toContain("- Office (billing address of WORK): street: 2 High St");
    expect(told).toContain("country United Kingdom (GB); country code +44; without");
    expect(told).toContain("stored no email address");
    expect(await detailsText({ addresses: [] }, [])).toContain(
      "no address, no phone number, no email address",
    );
  });

  it("take over the addresses that cards held before, once", () => {
    const sql = nodeSql();
    const store = () => {
      const storage = fake<SqlStorage>(sql);
      return { secrets: new SecretStore(storage), details: new DetailsStore(storage) };
    };
    store();
    const card = (name: string, address: unknown) =>
      sql.exec(
        "INSERT INTO secrets (repo, name, how, value, updated_at) VALUES ('', ?, ?, '{}', 1)",
        name,
        JSON.stringify({ kind: "typed", form: "card", card: "Visa ending 4242", address }),
      );
    card("A", HOME.address);
    card("B", "2 High St, London");
    card("C", HOME.address);
    card("D", {});
    for (const { secrets, details } of [store(), store()]) {
      const { addresses } = details.get();
      expect(addresses.map(({ name, address }) => [name, address])).toEqual([
        ["Billing address", HOME.address],
        ["Billing address of B", { street: "2 High St, London" }],
      ]);
      const [first, second] = addresses.map(({ id }) => id);
      expect(secrets.all().map(({ use }) => ("billing" in use ? use.billing : undefined))).toEqual([
        first,
        second,
        first,
        undefined,
      ]);
    }
  });
});
