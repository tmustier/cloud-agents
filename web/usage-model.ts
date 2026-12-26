import type { ModelUsage } from "../src/usage.ts";
import { sumOf } from "../src/usage.ts";

export type Measure = "cost" | "tokens";

export type Share = ModelUsage & { key: string };

export function tokensOf({ input, output, cacheRead, cacheWrite }: ModelUsage): number {
  return input + output + cacheRead + cacheWrite;
}

export const amountOf = (usage: ModelUsage, measure: Measure): number =>
  measure === "cost" ? usage.cost : tokensOf(usage);

/** The share of what was sent to the model that its cache held; undefined when nothing was sent. */
export function cachedShare({ input, cacheRead, cacheWrite }: ModelUsage): number | undefined {
  const sent = input + cacheRead + cacheWrite;
  return sent === 0 ? undefined : cacheRead / sent;
}

/** `rows` added up by what `keyOf` says of each, the largest first. */
export function sharesOf<Row extends ModelUsage>(
  rows: ReadonlyArray<Row>,
  keyOf: (row: Row) => string,
  measure: Measure,
): Array<Share> {
  return [...Map.groupBy(rows, keyOf)]
    .map(([key, own]) => ({ key, ...sumOf(own) }))
    .toSorted((a, b) => amountOf(b, measure) - amountOf(a, measure));
}

type Spender = {
  readonly id: string;
  readonly parentId?: string | undefined;
  readonly usageCost: number;
};

/** What the agents below `id` cost together. */
export function costBelow(agents: ReadonlyArray<Spender>, id: string): number {
  const children = Map.groupBy(agents, ({ parentId }) => parentId);
  const counted = new Set([id]);
  let cost = 0;
  for (const parent of counted) {
    for (const child of children.get(parent) ?? []) {
      if (!counted.has(child.id)) {
        counted.add(child.id);
        cost += child.usageCost;
      }
    }
  }
  return cost;
}
