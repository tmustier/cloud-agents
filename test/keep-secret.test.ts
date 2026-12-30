import { describe, expect, it } from "vite-plus/test";
import { parseConnectAsk } from "../src/connect-ask.ts";
import { parseKeeping, parseKept } from "../src/keep-secret.ts";
import type { KeepIn } from "../src/keep-secret.ts";
import { KeepTickets } from "../src/keep-tickets.ts";
import { parseSignedIn } from "../src/sign-in-view.ts";
import { isSameUse, parseSecretUse } from "../src/secrets.ts";
import { nodeSql } from "./node-sql.ts";

const GOOGLE = "console.cloud.google.com";

const use = (hosts: Array<string>, how = {}) => parseSecretUse({ kind: "proxy", hosts, ...how });

describe("taking a secret off a page", () => {
  it("reads where it is and where it goes", () => {
    expect(
      parseKeeping({
        site: `https://${GOOGLE}/auth/clients`,
        press: " Create ",
        label: "Client secret",
        app: { connector: "gmail", for: "send", idLabel: "Client ID" },
      }),
    ).toEqual({
      from: { site: GOOGLE, press: "Create", label: "Client secret", idLabel: "Client ID" },
      to: { kind: "app", connector: "gmail", purpose: "send" },
    });
    expect(
      parseKeeping({
        site: "example.com",
        label: "Key",
        name: "EXAMPLE_KEY",
        kind: "request",
        hosts: ["api.example.com"],
      }),
    ).toEqual({
      from: { site: "example.com", label: "Key" },
      to: {
        kind: "secret",
        name: "EXAMPLE_KEY",
        use: {
          kind: "proxy",
          hosts: ["api.example.com"],
          header: "Authorization: Bearer {secret}",
        },
      },
    });
    expect(parseKeeping({ site: "example.com", label: "Key", name: "EXAMPLE_KEY" })).toMatchObject({
      to: { kind: "secret", name: "EXAMPLE_KEY" },
    });
  });

  it("says what is missing or doesn't fit", () => {
    const page = { site: "example.com", label: "Key" };
    const wrong: Array<[unknown, string]> = [
      ["Key", "Give site"],
      [{ site: "example.com", name: "KEY" }, "words beside"],
      [page, "either name"],
      [{ ...page, name: "KEY", app: {} }, "either name"],
      [{ ...page, name: "my key" }, "environment variable"],
      [{ ...page, name: "KEY", kind: "card" }, "payment card"],
      [{ ...page, name: "KEY", kind: "request" }, "needs hosts"],
      [{ ...page, app: { connector: "gmail", for: "send" } }, "idLabel"],
      [{ ...page, app: { connector: "gmail", for: "post", idLabel: "ID" } }, "agents or send"],
    ];
    for (const [args, says] of wrong) {
      expect(String(parseKeeping(args))).toContain(says);
    }
  });

  it("takes only a value from the sandbox, with the ID that belongs to it", () => {
    expect(parseKept({ secret: "s", id: "i", name: "OTHER" })).toEqual({ secret: "s", id: "i" });
    expect(parseKept({ secret: "" })).toBeUndefined();
    expect(parseKept({ secret: "s", id: 5 })).toBeUndefined();
  });

  it("hands each ticket's place out once, in time and to its own agent, and knows what an agent had kept", () => {
    const tickets = new KeepTickets(nodeSql());
    const to: KeepIn = { kind: "secret", name: "KEY", use: { kind: "env" } };
    const ticket = tickets.issue("a", to, 0);
    expect(tickets.redeem("b", ticket, 1)).toBeUndefined();
    expect(tickets.redeem("a", ticket, 1)).toEqual({ to, approved: false });
    expect(tickets.redeem("a", ticket, 1)).toBeUndefined();
    expect(tickets.redeem("a", tickets.issue("a", to, 0, true), 1)).toEqual({ to, approved: true });
    expect(tickets.redeem("a", tickets.issue("a", to, 0), 120_000)).toBeUndefined();
    tickets.note("a", to);
    tickets.note("a", to);
    expect(tickets.keptBy("a")).toEqual([{ kind: "secret", name: "KEY" }]);
    expect(tickets.keptBy("b")).toEqual([]);
  });

  it("tells whether a secret would still go where it goes now", () => {
    expect(isSameUse(use(["a.example", "b.example"]), use(["b.example", "a.example"]))).toBe(true);
    expect(isSameUse(use(["a.example"]), use(["a.example", "evil.example"]))).toBe(false);
    expect(isSameUse(use(["a.example"]), use(["a.example"], { header: "X-Key: {secret}" }))).toBe(
      false,
    );
    expect(isSameUse(use(["a.example"]), { kind: "env" })).toBe(false);
  });
});

describe("a sign-in that an agent asks for", () => {
  it("is for agents or for sending", () => {
    expect(parseConnectAsk({ connector: " gmail ", for: "send", client: "x" })).toEqual({
      connector: "gmail",
      purpose: "send",
    });
    expect(() => parseConnectAsk({ connector: "gmail", for: "post" })).toThrow("agents or send");
    expect(() => parseConnectAsk("gmail")).toThrow("an object");
  });

  it("shows only a card that is whole", () => {
    const card = {
      connector: "gmail",
      service: "Gmail",
      serviceId: "gmail",
      purpose: "send",
      allows: "Send what you approve",
      where: "desktop",
      at: 5,
    };
    expect(parseSignedIn(card)).toEqual(card);
    expect(parseSignedIn({ ...card, account: "ada@example.com" })).toMatchObject({
      account: "ada@example.com",
    });
    expect(parseSignedIn({ ...card, where: "moon" })).toBeUndefined();
  });
});
