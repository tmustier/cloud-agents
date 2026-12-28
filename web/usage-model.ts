import type { CloudflareProduct } from "../src/cloudflare-costs.ts";
import type { ModelUsage, UsageReport } from "../src/usage.ts";
import { NO_USAGE, sumOf } from "../src/usage.ts";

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
    .toSorted((a, b) => amountOf(b, measure) - amountOf(a, measure) || tokensOf(b) - tokensOf(a));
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

/** A model's use or a Cloudflare product's cost, on a day, for an agent or for the whole account. */
export type Spend = ModelUsage & {
  day: string;
  agentId?: string | undefined;
  model?: string;
  product?: CloudflareProduct;
};

/** Every row of `report`, models' and Cloudflare's alike. */
export function spendsOf(report: UsageReport): Array<Spend> {
  return [
    ...report.rows,
    ...(report.cloudflare?.rows ?? []).map(({ day, product, agentId, cost }) => ({
      ...NO_USAGE,
      day,
      product,
      agentId,
      cost,
    })),
  ];
}

/** The key of the project of a Cloudflare cost no agent had, such as the Worker's requests. */
export const ACCOUNT = "";
/** The key of agents kept in no project. */
export const NO_PROJECT = "-";

type Placed = {
  readonly id: string;
  readonly parentId?: string | undefined;
  readonly project?: { readonly id: string; readonly name: string } | undefined;
};

/** Who each agent belongs to: the agent its owner started, at the top of those that started it, and its project. */
export function placesOf(agents: ReadonlyArray<Placed>) {
  const byId = new Map(agents.map((agent) => [agent.id, agent]));
  const names = new Map(
    agents.flatMap(({ project }) => (project ? [[project.id, project.name]] : [])),
  );
  const topOf = (id: string): string => {
    const seen = new Set<string>();
    let at = id;
    for (let parent = byId.get(at)?.parentId; parent !== undefined && !seen.has(parent);) {
      seen.add(at);
      at = parent;
      parent = byId.get(at)?.parentId;
    }
    return at;
  };
  return {
    topOf,
    /** The id of its project, or of its starter's when it is in none; `ACCOUNT` for a cost no agent had. */
    projectOf: (spend: Pick<Spend, "agentId">): string =>
      spend.agentId === undefined
        ? ACCOUNT
        : ((byId.get(spend.agentId)?.project ?? byId.get(topOf(spend.agentId))?.project)?.id ??
          NO_PROJECT),
    nameOf: (project: string): string | undefined => names.get(project),
  };
}

/** The days a press on `day` shows: that day alone, then from it to the next pressed, then all again. */
export function pressed(
  span: { from: string; to: string } | undefined,
  day: string,
): { from: string; to: string } | undefined {
  if (span === undefined) {
    return { from: day, to: day };
  }
  if (span.from === span.to && span.from !== day) {
    return span.from < day ? { from: span.from, to: day } : { from: day, to: span.from };
  }
  return undefined;
}
