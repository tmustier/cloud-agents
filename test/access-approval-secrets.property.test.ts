import { expect, it } from "vite-plus/test";
import { temporaryState } from "./node-worker.ts";
import { fc } from "./property.ts";
import { GivenOnce, ONCE_MS } from "../src/given-once.ts";
import { SecretStore } from "../src/secret-store.ts";
import { parseCard, withoutTyped } from "../src/typed-secrets.ts";

const testValue = fc.string().map((text) => `synthetic:${text}!`);

it("a saved typing ticket follows neither replacements nor a change of scope", async () => {
  await fc.assert(
    fc.property(
      testValue,
      fc.boolean(),
      fc.constantFrom(
        "same",
        "update",
        "replace",
        "override",
        "remove",
        "other repo",
        "lost checkout",
      ),
      fc.boolean(),
      (value, local, action, late) => {
        using state = temporaryState("owner");
        const sql = state.storage.sql;
        sql.exec("CREATE TABLE agents (id TEXT PRIMARY KEY, repo TEXT, checkout_failed INTEGER)");
        sql.exec("INSERT INTO agents VALUES ('a','me/project',0), ('b','me/project',0)");
        sql.exec(`CREATE TABLE typed_tickets (
          ticket TEXT PRIMARY KEY, agent_id TEXT NOT NULL, name TEXT NOT NULL, part TEXT, until INTEGER NOT NULL)`);
        sql.exec("INSERT INTO typed_tickets VALUES ('unscoped','a','FIELD',NULL,100)");
        const store = new SecretStore(sql);
        const name = "FIELD";
        const scope = local ? ["me/project"] : undefined;
        const set = (text: string, repos?: Array<string>) =>
          store.set({
            name,
            value: text,
            use: { kind: "typed", form: "text" },
            ...(repos && { repos }),
          });
        set("fallback");
        set(value, scope);
        expect(store.redeemTyped("a", "unscoped", 1)).toBeUndefined();
        const ticket = store.typedTicket("a", name, undefined, 1);
        switch (action) {
          case "same":
            break;
          case "update":
            set(`${value}!`, scope);
            break;
          case "replace":
            store.remove(name, scope);
            set("replacement", scope);
            break;
          case "override":
            set("override", ["me/project"]);
            break;
          case "remove":
            store.remove(name, scope);
            break;
          case "other repo":
            set("other", ["me/other"]);
            break;
          case "lost checkout":
            sql.exec("UPDATE agents SET checkout_failed = 1");
            break;
        }
        const same =
          action === "same" || action === "other repo" || (action === "lost checkout" && !local);
        const reopened = new SecretStore(sql);
        const now = late ? 1_000_000 : 2;
        expect(reopened.redeemTyped("b", ticket, now)).toBeUndefined();
        expect(reopened.redeemTyped("a", ticket, now)).toEqual(
          same && !late ? { text: value } : undefined,
        );
        expect(reopened.redeemTyped("a", ticket, now)).toBeUndefined();
      },
    ),
  );
});

it("only the last ticket of a one-use value works, once; used and replaced values stay masked until expiry", async () => {
  await fc.assert(
    fc.asyncProperty(
      fc.array(
        fc.constantFrom(
          "give",
          "issue",
          "redeem",
          "wrong agent",
          "wrong site",
          "previous",
          "expire",
          "restart",
        ),
        { minLength: 1, maxLength: 24 },
      ),
      async (steps) => {
        using state = temporaryState("owner");
        const sql = state.storage.sql;
        let store = new GivenOnce(sql);
        const name = "once:code",
          site = "a.example.test";
        let now = 0;
        const history: Array<{ value: string; until: number }> = [];
        const tickets: Array<string> = [];
        let available = false;
        let current: string | undefined;
        const give = async () => {
          const value = `synthetic-${history.length}!`;
          await store.give("a", { site, values: [{ name, value }] }, now);
          history.push({ value, until: now + ONCE_MS });
          current = undefined;
          available = true;
        };
        const issue = () => {
          const result = store.ticket("a", name, site, now);
          expect("ticket" in result).toBe(available);
          if ("ticket" in result) {
            current = result.ticket;
            tickets.push(current);
          }
        };
        await give();
        issue();
        for (const action of [...steps, "redeem", "redeem"]) {
          const ticket = tickets.at(action === "previous" ? -2 : -1) ?? "missing";
          switch (action) {
            case "give":
              await give();
              break;
            case "issue":
              issue();
              break;
            case "wrong site":
              expect(store.ticket("a", name, `other.${site}`, now)).toHaveProperty("error");
              break;
            case "wrong agent":
              expect(store.redeem("b", ticket, now)).toBeUndefined();
              break;
            case "expire":
              now = history.at(-1)?.until ?? now;
              current = undefined;
              available = false;
              break;
            case "restart":
              store = new GivenOnce(sql);
              break;
            default: {
              const ok = ticket === current;
              expect(store.redeem("a", ticket, now)).toEqual(
                ok ? { text: history.at(-1)?.value } : undefined,
              );
              if (ok) {
                current = undefined;
                available = false;
              }
            }
          }
          const values = history.map((one) => one.value).join("\n");
          expect(withoutTyped(values, store.typedFor("a", now))).toBe(
            history.map((one) => (one.until > now ? `[${name}]` : one.value)).join("\n"),
          );
          now++;
        }
      },
    ),
  );
});

it("card numbers are masked with every separator accepted at entry", async () => {
  await fc.assert(
    fc.property(
      fc.array(fc.constantFrom("", " ", "-", "  ", "\u00a0", "\u202f", "\t"), {
        minLength: 3,
        maxLength: 3,
      }),
      testValue,
      (gaps, text) => {
        const number = ["4242", ...gaps.map((gap) => `${gap}4242`)].join("");
        const value = JSON.stringify({ number, expiry: "10/30", name: "Sample", code: "719" });
        expect(parseCard(value).number).toBe("4242".repeat(4));
        expect(
          withoutTyped(`${number}\nCode: 719\n${text}`, [
            { name: "CARD", form: "card", value },
            { name: "FIELD", form: "text", value: text },
          ]),
        ).toBe("[CARD number]\nCode: [CARD security code]\n[FIELD]");
      },
    ),
  );
});
