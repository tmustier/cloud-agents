import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vite-plus/test";
import { SecretStore } from "../src/secret-store.ts";
import {
  describeUse,
  parseSecretChange,
  secretExports,
  secretHeaders,
  secretHosts,
  secretsText,
} from "../src/secrets.ts";
import { parseCard, parseTyping, toType, withoutTyped } from "../src/typed-secrets.ts";
import { withSlash } from "../web/card-expiry.ts";

const VISA = { number: "4242 4242 4242 4242", expiry: "3/30", code: "737", name: " Ada Lovelace " };
const STORED = {
  number: "4242424242424242",
  month: "03",
  year: "2030",
  code: "737",
  name: "Ada Lovelace",
};
const card = (parts: Partial<typeof VISA> = {}) => JSON.stringify({ ...VISA, ...parts });
const typed = (keys: string) => keys.split("").reduce((entry, key) => withSlash(entry + key), "");

/** Stands in for a platform object with only the parts used here. */
function fake<T>(parts: unknown): T {
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the point of a fake.
  return parts as T;
}

function store(agents: Record<string, string | null>): SecretStore {
  const database = new DatabaseSync(":memory:");
  database.exec("CREATE TABLE agents (id TEXT PRIMARY KEY, repo TEXT, checkout_failed INTEGER)");
  for (const [id, repo] of Object.entries(agents)) {
    database.prepare("INSERT INTO agents VALUES (?, ?, NULL)").run(id, repo);
  }
  const sql = {
    exec: (query: string, ...bindings: Array<string | number | null>) => {
      const statement = database.prepare(query);
      const isRead = /^(?:SELECT|PRAGMA)/.test(query) || query.includes("RETURNING");
      const rows = isRead ? statement.all(...bindings) : [];
      const rowsWritten = isRead ? 0 : Number(statement.run(...bindings).changes);
      return { toArray: () => rows, rowsWritten };
    },
  };
  return new SecretStore(fake<SqlStorage>(sql));
}

function withCard(): SecretStore {
  const secrets = store({ trip: "me/trip", other: null });
  secrets.set(
    parseSecretChange("CARD", ["me/trip"], { value: card(), use: { kind: "typed", form: "card" } }),
  );
  secrets.set(
    parseSecretChange("PASSPORT", undefined, {
      value: "PA1234567",
      use: { kind: "typed", form: "text" },
    }),
  );
  return secrets;
}

describe("a card", () => {
  it("is read however it was typed, and stored one way", () => {
    expect(parseCard(card())).toEqual(STORED);
    expect(parseCard(card({ number: "4242-4242-4242-4242", expiry: "03 / 2030" }))).toEqual(STORED);
    expect(parseCard(card({ expiry: "0330" }))).toEqual(STORED);
    expect(parseCard(card({ expiry: "032030" }))).toEqual(STORED);
    expect(parseCard(JSON.stringify(STORED))).toEqual(STORED);
  });

  it("can be typed on a keypad without a slash, and corrected", () => {
    expect(typed("0330")).toBe("03/30");
    expect(typed("1230")).toBe("12/30");
    expect(typed("330")).toBe("3/30");
    expect(typed("032030")).toBe("03/2030");
    expect(typed("03/30")).toBe("03/30");
    for (const entry of ["", "0", "03", "03/", "3/30", "03 / 30"]) {
      expect(withSlash(entry)).toBe(entry);
    }
  });

  it("is refused when mistyped, without repeating it", () => {
    for (const [parts, problem] of [
      [{ number: "4242 4242 4242 4241" }, "check digit"],
      [{ number: "4242" }, "check digit"],
      [{ expiry: "13/30" }, "expiry"],
      [{ expiry: "1330" }, "expiry"],
      [{ expiry: "330" }, "expiry"],
      [{ code: "12" }, "security code"],
      [{ name: " " }, "name"],
    ] as const) {
      expect(() => parseCard(card(parts))).toThrow(problem);
    }
    expect(() => parseCard("4242424242424242")).toThrow("JSON");
    const refusal = (() => {
      try {
        parseCard(card({ number: "4242 4242 4242 4241" }));
      } catch (error) {
        return String(error);
      }
      return "";
    })();
    expect(refusal).not.toContain("4241");
  });
});

describe("a secret that is typed into pages", () => {
  it("is named by brand and last digits, which follow the value", () => {
    const secrets = withCard();
    const [first] = secrets.forAgent("trip");
    expect(first).toMatchObject({
      name: "CARD",
      use: { kind: "typed", form: "card", card: "Visa ending 4242" },
    });
    secrets.set(
      parseSecretChange("CARD", ["me/trip"], { value: card({ number: "5555555555554444" }) }),
    );
    expect(secrets.forAgent("trip")[0]?.use).toMatchObject({ card: "Mastercard ending 4444" });
    expect(() => secrets.set(parseSecretChange("CARD", ["me/trip"], { value: "4242" }))).toThrow(
      "CARD: a card is JSON",
    );
    expect(() =>
      secrets.set(
        parseSecretChange("TWO", undefined, {
          value: "a\nb",
          use: { kind: "typed", form: "text" },
        }),
      ),
    ).toThrow("one line");
  });

  it("keeps which address it is billed to until that is changed", () => {
    const secrets = withCard();
    const billing = () => secrets.forAgent("trip")[0]?.use;
    const use = { kind: "typed", form: "card" };
    const set = (change: Parameters<typeof parseSecretChange>[2]) =>
      secrets.set(parseSecretChange("CARD", ["me/trip"], change));
    set({ use: { ...use, billing: "office" } });
    set({ value: card({ number: "5555555555554444" }), use });
    expect(billing()).toMatchObject({ card: "Mastercard ending 4444", billing: "office" });
    set({ use: { ...use, billing: "" } });
    expect(billing()).toMatchObject({ billing: "" });
    expect(() => set({ use: { ...use, address: { city: "York" } } })).toThrow("load this page");
  });

  it("defaults approval to on for new cards and off for text, and keeps or clears it per secret", () => {
    const secrets = withCard();
    const useOf = (name: string) => {
      const found = secrets.forAgent("trip").find((one) => one.name === name);
      if (found === undefined) {
        throw new Error(`missing ${name}`);
      }
      return found.use;
    };
    expect(useOf("CARD")).toMatchObject({ approve: true });
    expect(describeUse(useOf("CARD"))).toBe(
      "Visa ending 4242, typed into payment forms when you approve; agents cannot read it",
    );
    expect(secretsText(secrets.forAgent("trip"), "me/trip")).toContain(
      "- CARD: a payment card, Visa ending 4242 (asks your owner first)",
    );

    secrets.set(
      parseSecretChange("CARD", ["me/trip"], {
        value: card({ number: "5555555555554444" }),
        use: { kind: "typed", form: "card", billing: "office" },
      }),
    );
    expect(useOf("CARD")).toMatchObject({
      card: "Mastercard ending 4444",
      billing: "office",
      approve: true,
    });

    secrets.set(
      parseSecretChange("CARD", ["me/trip"], {
        use: { kind: "typed", form: "card", approve: false },
      }),
    );
    expect(useOf("CARD")).not.toHaveProperty("approve");
    expect(describeUse(useOf("CARD"))).toBe(
      "Mastercard ending 4444, typed into payment forms; agents cannot read it",
    );
    expect(secretsText(secrets.forAgent("trip"), "me/trip")).not.toContain("asks your owner first");

    secrets.set(
      parseSecretChange("CARD", ["me/trip"], {
        value: card(),
        use: { kind: "typed", form: "card", billing: "home" },
      }),
    );
    expect(useOf("CARD")).not.toHaveProperty("approve");
    expect(useOf("CARD")).toMatchObject({ card: "Visa ending 4242", billing: "home" });

    secrets.set(
      parseSecretChange("NO_ASK_CARD", ["me/trip"], {
        value: card(),
        use: { kind: "typed", form: "card", approve: false },
      }),
    );
    expect(useOf("NO_ASK_CARD")).not.toHaveProperty("approve");

    expect(useOf("PASSPORT")).toEqual({ kind: "typed", form: "text" });
    secrets.set(
      parseSecretChange("PASSPORT", undefined, {
        use: { kind: "typed", form: "text", approve: true },
      }),
    );
    expect(useOf("PASSPORT")).toEqual({ kind: "typed", form: "text", approve: true });
    expect(describeUse(useOf("PASSPORT"))).toBe(
      "typed into web pages when you approve; agents cannot read it",
    );
    secrets.set(
      parseSecretChange("PASSPORT", undefined, {
        use: { kind: "typed", form: "text", approve: false },
      }),
    );
    expect(useOf("PASSPORT")).toEqual({ kind: "typed", form: "text" });

    expect(() =>
      parseSecretChange("PASSPORT", undefined, {
        use: { kind: "typed", form: "text", approve: "yes" },
      }),
    ).toThrow("approve must be true or false");
  });

  it("is in no request, no environment and no list an agent or the page gets", () => {
    const secrets = withCard();
    const values = secrets.valuesForAgent("trip");
    expect(secretExports(values)).toBe("");
    expect(secretHosts(values)).toEqual([]);
    expect(secretHeaders(values, { host: "api.stripe.com", path: "/" })).toEqual([]);
    const told = secretsText(secrets.forAgent("trip"), "me/trip");
    expect(told).toContain("- CARD: a payment card, Visa ending 4242");
    expect(told).toContain("- PASSPORT: one line of text");
    expect(told).toContain("type_secret");
    const shown = JSON.stringify([
      told,
      secrets.all().map(({ name, use }) => ({ name, use })),
      secrets.all().map(({ use }) => describeUse(use)),
    ]);
    for (const hidden of ["42424242", "737", "Ada", "PA1234567", "2030"]) {
      expect(shown).not.toContain(hidden);
    }
  });

  it("is handed out once, soon, to the agent it was approved for, whole or a part", () => {
    const secrets = withCard();
    const ticket = secrets.typedTicket("trip", "CARD", undefined, 1000);
    expect(secrets.redeemTyped("other", ticket, 1001)).toBeUndefined();
    expect(secrets.redeemTyped("trip", ticket, 1001)).toEqual({ card: STORED });
    expect(secrets.redeemTyped("trip", ticket, 1002)).toBeUndefined();
    const late = secrets.typedTicket("trip", "CARD", "expiry", 1000);
    expect(secrets.redeemTyped("trip", late, 1000 + 10 * 60_000)).toBeUndefined();
    for (const [part, text] of [
      ["number", "4242424242424242"],
      ["expiry", "0330"],
      ["month", "03"],
      ["year", "2030"],
      ["code", "737"],
      ["name", "Ada Lovelace"],
    ] as const) {
      const one = secrets.typedTicket("trip", "CARD", part, 2000);
      expect(secrets.redeemTyped("trip", one, 2001)).toEqual({ text });
    }
    const passport = secrets.typedTicket("other", "PASSPORT", undefined, 3000);
    expect(secrets.redeemTyped("other", passport, 3001)).toEqual({ text: "PA1234567" });
  });

  it("gives no ticket for what the agent does not have", () => {
    const secrets = withCard();
    expect(() => secrets.typedTicket("other", "CARD", undefined, 1)).toThrow("no secret CARD");
    expect(() => secrets.typedTicket("unknown", "PASSPORT", undefined, 1)).toThrow("no secret");
    expect(() => secrets.typedTicket("trip", "PASSPORT", "code", 1)).toThrow("only a card");
    secrets.set(parseSecretChange("PLAIN", undefined, { value: "v", use: { kind: "env" } }));
    expect(() => secrets.typedTicket("trip", "PLAIN", undefined, 1)).toThrow("no secret PLAIN");
    const ticket = secrets.typedTicket("trip", "CARD", undefined, 1);
    secrets.remove("CARD", ["me/trip"]);
    expect(secrets.redeemTyped("trip", ticket, 2)).toBeUndefined();
  });

  it("goes together with a part only when it is a card", () => {
    expect(() => toType({ name: "P", form: "text", value: "x" }, "code")).toThrow("only a card");
    expect(toType({ name: "P", form: "text", value: "x" }, undefined)).toEqual({ text: "x" });
  });
});

describe("what a tool printed after a secret was typed", () => {
  const typed = [
    { name: "CARD", form: "card", value: JSON.stringify(STORED) },
    { name: "PASSPORT", form: "text", value: "PA1234567" },
    { name: "PIN", form: "text", value: "4821" },
  ] as const;

  it("has no card number, however the page spaced it, nor its code where a field shows it", () => {
    const snapshot = [
      '- textbox "Name on card": Ada Lovelace',
      '  - textbox "Card number" [required, ref=e430]: 4242 4242 4242 4242',
      '  - textbox "Expiry date" [required, ref=e431]: 03/30',
      '  - textbox "Security code" [required, ref=e432]: 737',
      '- button "Pay €7.37" [ref=e425]',
    ].join("\n");
    const cleaned = withoutTyped(snapshot, typed);
    expect(cleaned).toContain('"Card number" [required, ref=e430]: [CARD number]');
    expect(cleaned).toContain('"Security code" [required, ref=e432]: [CARD security code]');
    expect(cleaned).toContain('"Expiry date" [required, ref=e431]: [CARD expiry]');
    expect(withoutTyped("textbox: 03 / 30\ntextbox: 03 / 2030\nflight 203/30", typed)).toBe(
      "textbox: [CARD expiry]\ntextbox: [CARD expiry]\nflight 203/30",
    );
    expect(cleaned).toContain("Pay €7.37");
    expect(withoutTyped('{"cardnumber":"4242424242424242","cvc":"737"}\n', typed)).toBe(
      '{"cardnumber":"[CARD number]","cvc":"737"}\n',
    );
    expect(withoutTyped("4242-4242-4242-4242", typed)).toBe("[CARD number]");
    expect(withoutTyped('"737"', typed)).toBe('"[CARD security code]"');
  });

  it("has no text secret either, and leaves short ones in the middle of a line alone", () => {
    expect(withoutTyped("passport PA1234567, issued", typed)).toBe("passport [PASSPORT], issued");
    expect(withoutTyped("line 4821 of 9000\nPIN: 4821", typed)).toBe(
      "line 4821 of 9000\nPIN: [PIN]",
    );
    expect(withoutTyped("flight QF737 on a 737-800, 1737 seats", typed)).toBe(
      "flight QF737 on a 737-800, 1737 seats",
    );
    expect(withoutTyped("nothing here", typed)).toBe("nothing here");
  });
});

describe("a call of type_secret", () => {
  it("names a secret, a site and a reason, and of a card a part", () => {
    const reason = "A$50 deposit, Harbour Salon, Tue 29 Dec 12:15";
    expect(
      parseTyping({ secret: "CARD", site: "https://WWW.Fresha.com/checkout?x=1", reason }),
    ).toEqual({
      secret: "CARD",
      site: "www.fresha.com",
    });
    expect(parseTyping({ secret: "CARD", site: "localhost:8765", reason, part: "code" })).toEqual({
      secret: "CARD",
      site: "localhost",
      part: "code",
    });
    for (const [args, problem] of [
      [{ site: "a.example", reason }, "name of the secret"],
      [{ secret: "CARD", site: "a.example" }, "what your owner is approving"],
      [{ secret: "CARD", site: "a.example", reason: " " }, "what your owner is approving"],
      [{ secret: "CARD", reason }, "site of the page"],
      [{ secret: "CARD", site: "a b", reason }, "site of the page"],
      [{ secret: "CARD", site: "a.example", reason, part: "pin" }, "part is one of"],
      ["CARD", "secret, site and reason"],
    ] as const) {
      const parsed = parseTyping(args);
      expect(parsed instanceof Error ? parsed.message : "").toContain(problem);
    }
  });
});
