import { parseAddress } from "./addresses";
import type { SavedAddress } from "./addresses";
import { appliedDetails, phoneIn } from "./details";
import type { Details } from "./details";
import { isJsonObject, parseJsonObject } from "./parse";

type Sql = Pick<SqlStorage, "exec">;

export class DetailsStore {
  readonly #sql: Sql;

  constructor(sql: Sql) {
    this.#sql = sql;
    sql.exec(
      "CREATE TABLE IF NOT EXISTS owner_details (id INTEGER PRIMARY KEY CHECK (id = 1), details TEXT NOT NULL)",
    );
    this.#adoptCardAddresses();
  }

  get(): Details {
    const [row] = this.#sql
      .exec<{ details: string }>("SELECT details FROM owner_details")
      .toArray();
    return appliedDetails({ addresses: [] }, row === undefined ? {} : parseJsonObject(row.details));
  }

  async change(change: unknown): Promise<Details> {
    return this.#apply(change, await phoneIn(change));
  }

  #apply(change: unknown, phone?: string): Details {
    const details = appliedDetails(this.get(), change, phone);
    this.#sql.exec(
      "INSERT INTO owner_details (id, details) VALUES (1, ?) ON CONFLICT (id) DO UPDATE SET details = excluded.details",
      JSON.stringify(details),
    );
    return details;
  }

  #adoptCardAddresses(): void {
    const rows = this.#sql
      .exec<{ repo: string; name: string; how: string }>(
        `SELECT repo, name, how FROM secrets WHERE how LIKE '%"form":"card"%' AND how LIKE '%"address":%'`,
      )
      .toArray();
    for (const { repo, name, how } of rows) {
      const { address: held, ...use } = parseJsonObject(how);
      const address = parseAddress(isJsonObject(held) ? held : { street: held });
      if (Object.keys(address).length > 0) {
        const { addresses } = this.get();
        const same = addresses.find(
          (one) => JSON.stringify(one.address) === JSON.stringify(address),
        );
        const saved: SavedAddress = same ?? {
          id: crypto.randomUUID(),
          name: addresses.length === 0 ? "Billing address" : `Billing address of ${name}`,
          address,
        };
        if (same === undefined) {
          this.#apply({ addresses: [...addresses, saved] });
        }
        use["billing"] = saved.id;
      }
      this.#sql.exec(
        "UPDATE secrets SET how = ? WHERE repo = ? AND name = ?",
        JSON.stringify(use),
        repo,
        name,
      );
    }
  }
}
