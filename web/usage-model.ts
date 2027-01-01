import type { Bills, CostProject } from "../src/bills.ts";
import type { CloudflareProduct } from "../src/cloudflare-costs.ts";
import { isCostSource, projectNamed, sourceName, unitOf } from "../src/cost-sources.ts";
import type { CostSource, SourceHome } from "../src/cost-sources.ts";
import type { ModelUsage, UsageReport } from "../src/usage.ts";
import { sumOfMisses } from "../src/cache-misses.ts";
import { sumOf } from "../src/usage.ts";
import { modelName } from "../clients/pi-roam/shared/model-name.ts";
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
  testCopies: "Test copies' containers",
  containers: "Other containers",
  r2: "R2 storage",
  d1: "D1 databases",
  builds: "Workers Builds",
};

/** What a service charged for one thing on a day. */
export type Charge = {
  day: string;
  /** `cloudflare`, `github`, `e2b`, `sailbox` or a model provider. */
  service: string;
  /** What of it, in words. */
  part: string;
  agentId?: string | undefined;
  /** What it was for when no agent's. */
  source?: CostSource | undefined;
  cost: number;
  /** Of GitHub Actions. */
  minutes: number;
};

/** Every charge of `bills` that grows with use, whoever sends it. */
export function chargesOf({
  cloudflare,
  github,
  e2b,
  sailbox,
  keys,
}: Pick<Bills, "cloudflare" | "github" | "e2b" | "sailbox" | "keys">): Array<Charge> {
  return [
    ...(cloudflare?.rows ?? []).map(({ day, product, agentId, source, cost }) => ({
      day,
      service: "cloudflare",
      part: PRODUCTS[product],
      agentId,
      source,
      cost,
      minutes: 0,
    })),
    ...(github?.rows ?? []).map(({ day, product, agentId, repo, cost, minutes = 0 }) => ({
      day,
      service: "github",
      part: product,
      agentId,
      source: agentId === undefined && repo !== undefined ? `repo:${repo}` : undefined,
      cost,
      minutes,
    })),
    ...(e2b ?? []).map((row) => ({
      ...row,
      service: "e2b",
      part: "E2B sandboxes (estimate)",
      minutes: 0,
    })),
    ...(sailbox?.rows ?? []).map((row) => ({
      ...row,
      service: "sailbox",
      part: "Sailbox sandboxes (estimate)",
      minutes: 0,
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
export const isReadOnce = ({ cloudflare, github, sailbox }: Bills): boolean =>
  [cloudflare, github, sailbox].every((bill) => bill === undefined || bill.readAt !== undefined);

function merged<Row extends { cost: number }>(
  rows: ReadonlyArray<Row>,
  keyOf: (row: Row) => string,
  merge: (sum: Row, row: Row) => Row,
): Array<Row> {
  return [...Map.groupBy(rows, keyOf).values()].map((own) => own.reduce(merge));
}

/** `bills` without the agents and other sources of its charges, which are most of it. */
export function withoutAgents({ cloudflare, github, e2b, sailbox, keys, ...rest }: Bills): Bills {
  return {
    ...rest,
    covered: [],
    sources: [],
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
    ...(e2b !== undefined && {
      e2b: merged(
        e2b.map((row) => ({ ...row, agentId: "" })),
        ({ day }) => day,
        (sum, { cost }) => ({ ...sum, cost: sum.cost + cost }),
      ),
    }),
    ...(sailbox !== undefined && {
      sailbox: {
        ...sailbox,
        rows: merged(
          sailbox.rows.map((row) => ({ ...row, agentId: "" })),
          ({ day }) => day,
          (sum, { cost }) => ({ ...sum, cost: sum.cost + cost }),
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

/** `report` without the agents behind it, which are most of it. */
export const usageWithoutAgents = (report: UsageReport): UsageReport => ({
  ...report,
  projects: [],
  rows: merged(
    report.rows.map((row) => ({ ...row, agentId: "" })),
    ({ day, model }) => `${day} ${model}`,
    (sum, row) => ({ ...sum, ...sumOf([sum, row]) }),
  ),
  ...(report.misses !== undefined && {
    misses: {
      ...report.misses,
      rows: merged(
        report.misses.rows.map((row) => ({ ...row, agentId: "" })),
        ({ day, model, cause }) => `${day} ${model} ${cause}`,
        (sum, row) => ({ ...sum, ...sumOfMisses([sum, row]) }),
      ),
      ...(report.misses.warm !== undefined && {
        warm: {
          ...report.misses.warm,
          rules: [],
          rows: merged(
            report.misses.warm.rows.map((row) => ({ ...row, agentId: "" })),
            ({ day, model, kind }) => `${day} ${model} ${kind}`,
            (sum, row) => ({ ...sum, ...sumOfMisses([sum, row]) }),
          ),
        },
      }),
    },
  }),
});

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

/** The key of the project of a cost that nothing says whose it is. */
export const ACCOUNT = "";
/** The key of agents kept in no project. */
export const NO_PROJECT = "-";

type Placed = {
  readonly id: string;
  readonly parentId?: string | undefined;
  readonly repo?: string | undefined;
  readonly project?: { readonly id: string; readonly name: string } | undefined;
};

/**
 * Who each cost belongs to: the agent its owner started, at the top of those that started it, and a project. An agent
 * that another one started in the repository of another project works for that one, wherever the list keeps it.
 */
export function placesOf(
  agents: ReadonlyArray<Placed>,
  projects: ReadonlyArray<CostProject> = [],
  sources: ReadonlyArray<SourceHome> = [],
) {
  const byId = new Map(agents.map((agent) => [agent.id, agent]));
  const names = new Map([
    ...agents.flatMap(({ project }) => (project ? [[project.id, project.name] as const] : [])),
    ...projects.map(({ id, name }) => [id, name] as const),
  ]);
  const homes = new Map(sources.map((home) => [home.source, home]));
  const repoOf = new Map(projects.map(({ id, repo }) => [id, repo?.toLowerCase()]));
  const paidBy = new Map<string, string | undefined>();
  const payerOf = (id: string): string | undefined => {
    if (paidBy.has(id)) {
      return paidBy.get(id);
    }
    const { parentId, repo, project } = byId.get(id) ?? {};
    // Agents that started each other in a circle end here.
    paidBy.set(id, project?.id);
    if (parentId === undefined) {
      return project?.id;
    }
    const worksIn = repo?.toLowerCase();
    const elsewhere =
      worksIn === undefined || (project && repoOf.get(project.id) === worksIn)
        ? undefined
        : projects.find((one) => repoOf.get(one.id) === worksIn)?.id;
    const isWithParent = project === undefined || project.id === byId.get(parentId)?.project?.id;
    const payer = elsewhere ?? (isWithParent ? payerOf(parentId) : project.id);
    paidBy.set(id, payer);
    return payer;
  };
  const tops = new Map<string, string>();
  const topOf = (id: string): string => {
    const known = tops.get(id);
    if (known !== undefined) {
      return known;
    }
    const seen = new Set<string>();
    let at = id;
    for (let parent = byId.get(at)?.parentId; parent !== undefined && !seen.has(parent);) {
      seen.add(at);
      at = parent;
      parent = byId.get(at)?.parentId;
    }
    tops.set(id, at);
    return at;
  };
  return {
    topOf,
    homeOf: (source: CostSource): SourceHome | undefined => homes.get(source),
    /** The id of a project, `NO_PROJECT` for an agent in none, or the source itself while it has no project. */
    projectOf: ({
      agentId,
      source,
    }: {
      agentId?: string | undefined;
      source?: string | undefined;
    }) =>
      agentId !== undefined
        ? (payerOf(agentId) ?? NO_PROJECT)
        : source === undefined
          ? ACCOUNT
          : (homes.get(source)?.project ?? unitOf(source)),
    projectName: (key: string): string =>
      key === NO_PROJECT
        ? "Agents in no project"
        : (names.get(key) ??
          (key === ACCOUNT || isCostSource(key) ? sourceName(key) : "Unknown project")),
  };
}

/** A source counts for its chosen project; a group choice leaves individual overrides alone. */
export function withCostProject(
  bills: Bills,
  source: CostSource,
  project: CostProject | undefined,
  home: SourceHome | undefined,
): Bills {
  const projects = bills.projects ?? [];
  const catalog =
    project !== undefined && !projects.some(({ id }) => id === project.id)
      ? [...projects, project]
      : projects;
  const sources = bills.sources?.map((row) => {
    if (row.source === source && home !== undefined) {
      return home;
    }
    if (row.source !== source && (unitOf(row.source) !== source || row.isChosen)) {
      return row;
    }
    const id = project?.id ?? projectNamed(row.source, catalog);
    return {
      source: row.source,
      isChosen: project !== undefined,
      ...(id !== undefined && { project: id }),
    };
  });
  return { ...bills, projects: catalog, ...(sources !== undefined && { sources }) };
}

export type Places = ReturnType<typeof placesOf>;

export type ProjectRow = { key: string; billed: number; worth: number };
export type Covered = { agentId: string; cost: number };

const isOther = ({ key }: ProjectRow) => key === ACCOUNT || key === NO_PROJECT || isCostSource(key);

export function projectRows(
  charges: ReadonlyArray<Charge>,
  covered: ReadonlyArray<Covered> | undefined,
  places: Places,
) {
  const billed = new Map(chargedBy(charges, places.projectOf).map(({ key, cost }) => [key, cost]));
  const worth = new Map(
    Array.from(Map.groupBy(covered ?? [], places.projectOf), ([key, own]) => [
      key,
      own.reduce((sum, { cost }) => sum + cost, 0),
    ]),
  );
  const rows = [...new Set([...billed.keys(), ...worth.keys()])]
    .flatMap((key) => {
      const row = { key, billed: billed.get(key) ?? 0, worth: worth.get(key) ?? 0 };
      return row.billed !== 0 || row.worth !== 0 ? [row] : [];
    })
    .toSorted((a, b) => b.billed + b.worth - (a.billed + a.worth));
  return {
    projects: rows.filter((row) => !isOther(row)),
    others: rows.filter(isOther).toSorted((a, b) => b.billed - a.billed),
  };
}

export function sourceRows(charges: ReadonlyArray<Charge>) {
  return chargedBy(charges, ({ source = ACCOUNT }) => source).filter(
    ({ key, cost, minutes }) => key !== ACCOUNT && (cost !== 0 || minutes > 0),
  );
}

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
