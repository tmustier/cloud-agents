import { googleProvider } from "@earendil-works/pi-ai/providers/google";
import type { ModelUsage, UsageRow } from "../usage";
import { ANTIGRAVITY } from "./sign-in";

type Prices = Pick<ModelUsage, "input" | "output" | "cacheRead" | "cacheWrite">;

const FREE: Prices = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };

let known: Map<string, Prices> | undefined;

/** What Google's API charges for a million tokens of the model the CLI calls `id`; nothing where it isn't known. */
export function apiPrices(id: string): Prices {
  known ??= new Map(
    googleProvider()
      .getModels()
      .map((model) => {
        const { input, output, cacheRead, cacheWrite } = model.cost;
        return [model.id, { input, output, cacheRead, cacheWrite }];
      }),
  );
  return known.get(id) ?? FREE;
}

/** `row`, with Antigravity's use at the API's prices: until 28 December 2026 it was kept as free. */
export function apiPriced(row: UsageRow): UsageRow {
  const prefix = `${ANTIGRAVITY}/`;
  if (!row.model.startsWith(prefix)) {
    return row;
  }
  const prices = apiPrices(row.model.slice(prefix.length));
  const cost =
    (row.input * prices.input +
      row.output * prices.output +
      row.cacheRead * prices.cacheRead +
      row.cacheWrite * prices.cacheWrite) /
    1_000_000;
  return { ...row, cost };
}
