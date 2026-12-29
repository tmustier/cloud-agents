import type { Bills } from "../src/bills.ts";
import type { CloudflareProduct } from "../src/cloudflare-costs.ts";
import type { ModelUsage } from "../src/usage.ts";
import { sumOf } from "../src/usage.ts";
import { modelName } from "../clients/pi-roam/model-name.ts";
import { providerIn } from "./model-families.ts";

export type Share = ModelUsage & { key: string };

export function tokensOf({ input, output, cacheRead, cacheWrite }: ModelUsage): number {
  return input + output + cacheRead + cacheWrite;
}

/** The share of what was sent to the model that its cache held; undefined when nothing was sent. */
export function cachedShare({ input, cacheRead, cacheWrite }: ModelUsage): number | undefined {
  const sent = input + cacheRead + cacheWrite;
  return sent === 0 ? undefined : cacheRead / sent;
}

/** `rows` added up by what `keyOf` says of each, the dearest first. */
export function sharesOf<Row extends ModelUsage>(
  rows: ReadonlyArray<Row>,
  keyOf: (row: Row) => string,
): Array<Share> {
  return [...Map.groupBy(rows, keyOf)]
    .map(([key, own]) => ({ key, ...sumOf(own) }))
    .toSorted((a, b) => b.cost - a.cost || tokensOf(b) - tokensOf(a));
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

const PRODUCTS: Record<CloudflareProduct, string> = {
  sandboxes: "Agents' sandboxes",
  durableObjects: "Durable Objects",
  workers: "Workers",
  jobs: "Jobs' containers",
  containers: "Other containers",
  r2: "R2 storage",
  d1: "D1 databases",
  builds: "Workers Builds",
};

/** What a service charged for one thing on a day. */
export type Charge = {
  day: string;
  /** `cloudflare`, `github` or a model provider. */
  service: string;
  /** What of it, in words. */
  part: string;
  agentId?: string | undefined;
  job?: string | undefined;
  cost: number;
  /** Of GitHub Actions. */
  minutes: number;
};

/** Every charge of `bills` that grows with use, whoever sends it. */
export function chargesOf({ cloudflare, github, keys }: Bills): Array<Charge> {
  return [
    ...(cloudflare?.rows ?? []).map(({ day, product, agentId, job, cost }) => ({
      day,
      service: "cloudflare",
      part: PRODUCTS[product],
      agentId,
      job,
      cost,
      minutes: 0,
    })),
    ...(github?.rows ?? []).map(({ day, product, agentId, cost, minutes = 0 }) => ({
      day,
      service: "github",
      part: product,
      agentId,
      cost,
      minutes,
    })),
    ...keys.map(({ day, model, agentId, cost }) => ({
      day,
      service: providerIn(model),
      part: modelName(model),
      agentId,
      cost,
      minutes: 0,
    })),
  ];
}

/** Whether `bills` has figures from every service it has a key to, so that its total means something. */
export const isReadOnce = ({ cloudflare, github }: Bills): boolean =>
  [cloudflare, github].every((bill) => bill === undefined || bill.readAt !== undefined);

function merged<Row extends { cost: number }>(
  rows: ReadonlyArray<Row>,
  keyOf: (row: Row) => string,
  merge: (sum: Row, row: Row) => Row,
): Array<Row> {
  return [...Map.groupBy(rows, keyOf).values()].map((own) => own.reduce(merge));
}

/** `bills` without the agents and jobs behind its charges, which are most of it. */
export function withoutAgents({ cloudflare, github, keys, ...rest }: Bills): Bills {
  return {
    ...rest,
    ...(cloudflare !== undefined && {
      cloudflare: {
        ...cloudflare,
        rows: merged(
          cloudflare.rows.map(({ day, product, cost }) => ({ day, product, cost })),
          ({ day, product }) => `${day} ${product}`,
          (sum, { cost }) => ({ ...sum, cost: sum.cost + cost }),
        ),
      },
    }),
    ...(github !== undefined && {
      github: {
        ...github,
        rows: merged(
          github.rows.map(({ day, product, cost, minutes = 0, worth = 0 }) => ({
            day,
            product,
            cost,
            minutes,
            worth,
          })),
          ({ day, product }) => `${day} ${product}`,
          (sum, { cost, minutes, worth }) => ({
            ...sum,
            cost: sum.cost + cost,
            minutes: sum.minutes + minutes,
            worth: sum.worth + worth,
          }),
        ),
      },
    }),
    keys: merged(
      keys.map((row) => ({ ...row, agentId: "" })),
      ({ day, model }) => `${day} ${model}`,
      (sum, { cost }) => ({ ...sum, cost: sum.cost + cost }),
    ),
  };
}

export type Charged = { key: string; cost: number; minutes: number };

export function totalOf(charges: ReadonlyArray<Pick<Charge, "cost" | "minutes">>) {
  return charges.reduce(
    (sum, { cost, minutes }) => ({ cost: sum.cost + cost, minutes: sum.minutes + minutes }),
    { cost: 0, minutes: 0 },
  );
}

/** `charges` added up by what `keyOf` says of each, the dearest first. */
export function chargedBy(
  charges: ReadonlyArray<Charge>,
  keyOf: (charge: Charge) => string,
): Array<Charged> {
  return [...Map.groupBy(charges, keyOf)]
    .map(([key, own]) => ({ key, ...totalOf(own) }))
    .toSorted((a, b) => b.cost - a.cost || b.minutes - a.minutes);
}

/** The key of the project of a cost no agent had, such as the Worker's requests. */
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
    projectOf: ({ agentId }: { agentId?: string | undefined }): string =>
      agentId === undefined
        ? ACCOUNT
        : ((byId.get(agentId)?.project ?? byId.get(topOf(agentId))?.project)?.id ?? NO_PROJECT),
    projectName: (key: string): string =>
      key === ACCOUNT
        ? "Account-wide"
        : key === NO_PROJECT
          ? "No project"
          : (names.get(key) ?? key),
  };
}

export type Places = ReturnType<typeof placesOf>;

export type Span = { from: string; to: string };

export const isIn = (span: Span | undefined, day: string): boolean =>
  span === undefined || (day >= span.from && day <= span.to);

/** The days a press on `day` shows: that day alone, then from it to the next pressed, then all again. */
export function pressed(span: Span | undefined, day: string): Span | undefined {
  if (span === undefined) {
    return { from: day, to: day };
  }
  if (span.from === span.to && span.from !== day) {
    return span.from < day ? { from: span.from, to: day } : { from: day, to: span.from };
  }
  return undefined;
}
