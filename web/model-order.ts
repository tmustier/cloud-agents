import type { AgentRow } from "../clients/pi-roam/shared/agent-row.ts";
import { modelName } from "../clients/pi-roam/shared/model-name.ts";
import type { ModelOption, Speed } from "../src/protocol.ts";
import { MAKER_LABELS, makerOf } from "./maker-logos.ts";
import { laterVersion, modelFamily, providerIn } from "./model-families.ts";

export type Choice = { model: string; thinking: string; speed: Speed };

/** Natural alphabetical order: `GPT-6.1 Terra` before `GPT-6.2 Sol`, `MiniMax M4` before `MiniMax M10`. */
export function compareNames(a: string, b: string): number {
  return (
    a.localeCompare(b, undefined, { numeric: true, sensitivity: "base" }) || a.localeCompare(b)
  );
}

export type Use = { count: number; lastAt: number };

export type ModelUse = {
  models: ReadonlyMap<string, Use>;
  providers: ReadonlyMap<string, Use>;
};

export type UsedAgent = Pick<AgentRow, "model" | "startedIn" | "access" | "createdAt">;

/** Counts the agents the user started in the page themselves, per model and per provider. */
export function usageFrom(agents: ReadonlyArray<UsedAgent>): ModelUse {
  const models = new Map<string, Use>();
  const providers = new Map<string, Use>();
  const bump = (map: Map<string, Use>, key: string, at: number) => {
    const before = map.get(key);
    map.set(key, {
      count: (before?.count ?? 0) + 1,
      lastAt: Math.max(before?.lastAt ?? 0, at),
    });
  };
  for (const agent of agents) {
    if (agent.access !== undefined || agent.startedIn !== "page") {
      continue;
    }
    bump(models, agent.model, agent.createdAt);
    bump(providers, providerIn(agent.model), agent.createdAt);
  }
  return { models, providers };
}

function compareUse(a: Use | undefined, b: Use | undefined): number {
  return (b?.count ?? 0) - (a?.count ?? 0) || (b?.lastAt ?? 0) - (a?.lastAt ?? 0);
}

/** Most used first, then most recently used, then natural alphabetical order. */
export function byUsageThenName<Item>(
  items: ReadonlyArray<Item>,
  keyOf: (item: Item) => string,
  nameOf: (item: Item) => string,
  uses: ReadonlyMap<string, Use>,
): Array<Item> {
  return items.toSorted(
    (a, b) =>
      compareUse(uses.get(keyOf(a)), uses.get(keyOf(b))) || compareNames(nameOf(a), nameOf(b)),
  );
}

/** Older models: most used first, then families alphabetically with the newest version of each family first. */
export function orderOlder<Item>(
  items: ReadonlyArray<Item>,
  idOf: (item: Item) => string,
  nameOf: (item: Item) => string,
  uses: ReadonlyMap<string, Use>,
): Array<Item> {
  return items
    .map((item) => ({ item, id: idOf(item), name: nameOf(item), ...modelFamily(nameOf(item)) }))
    .toSorted(
      (a, b) =>
        compareUse(uses.get(a.id), uses.get(b.id)) ||
        compareNames(a.family, b.family) ||
        laterVersion(a.version, b.version) ||
        compareNames(a.name, b.name),
    )
    .map(({ item }) => item);
}

// agent-default (not a user rule): 2026-12-30 — how many main picks sit at the top of the model selector.
export const TOP_PICKS = 5;

export type MainPick = {
  model: ModelOption | undefined;
  choice: Choice;
  /** True when the thinking level or speed came from the active selection or a local recent pick. */
  hasSavedMode: boolean;
};

/**
 * The user's main picks up top: the current-generation models they started most agents with, plus their active model and
 * recent local choices (keeping remembered thinking levels and speeds). Empty when there is at most one distinct pick,
 * unless `includeSingle` is set so the active selection stays visible above a provider directory.
 */
export function mainPicks({
  models,
  newestIds,
  value,
  recent,
  usage,
  fitChoice,
  limit = TOP_PICKS,
  includeSingle = false,
}: {
  models: ReadonlyArray<ModelOption>;
  newestIds: ReadonlySet<string>;
  value: Choice;
  recent: ReadonlyArray<Choice>;
  usage: ModelUse;
  fitChoice: (model: ModelOption | undefined, id: string) => Choice;
  limit?: number;
  includeSingle?: boolean;
}): Array<MainPick> {
  const byId = new Map(models.map((one) => [one.id, one]));
  const saved = new Map(recent.map((one) => [one.model, one]));
  saved.set(value.model, value);
  const recentOrder = new Map<string, number>();
  for (const [index, one] of [value, ...recent].entries()) {
    if (!recentOrder.has(one.model)) {
      recentOrder.set(one.model, index);
    }
  }
  const ids = new Set<string>([value.model]);
  for (const one of recent) {
    if (byId.has(one.model)) {
      ids.add(one.model);
    }
  }
  for (const id of newestIds) {
    if (byId.has(id) && (usage.models.get(id)?.count ?? 0) > 0) {
      ids.add(id);
    }
  }
  if (!includeSingle && ids.size <= 1) {
    return [];
  }
  const ranked = [...ids].toSorted((a, b) => {
    const byUse = compareUse(usage.models.get(a), usage.models.get(b));
    if (byUse !== 0) {
      return byUse;
    }
    const aRecent = recentOrder.get(a) ?? Number.POSITIVE_INFINITY;
    const bRecent = recentOrder.get(b) ?? Number.POSITIVE_INFINITY;
    if (aRecent !== bRecent) {
      return aRecent - bRecent;
    }
    return compareNames(byId.get(a)?.name ?? modelName(a), byId.get(b)?.name ?? modelName(b));
  });
  const top = ranked.slice(0, limit);
  const chosen = top.includes(value.model) ? top : [value.model, ...ranked.slice(0, limit - 1)];
  return chosen.map((id) => {
    const model = byId.get(id);
    const remembered = saved.get(id);
    return {
      model,
      choice: remembered ?? fitChoice(model, id),
      hasSavedMode: remembered !== undefined,
    };
  });
}

// agent-default (not a user rule): 2026-12-30 — minimum models before a multi-maker provider splits into maker sub-groups.
const MIN_FOR_MAKER_GROUPS = 7;

export type MakerGroup<Item> = {
  label: string;
  items: Array<Item>;
};

/**
 * Splits a large multi-maker provider's models into maker sub-groups (by usage, then alphabetically, with "Other" last).
 * Returns undefined when the provider is small or single-maker.
 */
export function groupByMaker<Item>(
  items: ReadonlyArray<Item>,
  idOf: (item: Item) => string,
  uses: ReadonlyMap<string, Use>,
): Array<MakerGroup<Item>> | undefined {
  if (items.length < MIN_FOR_MAKER_GROUPS) {
    return undefined;
  }
  const buckets = new Map<string, { label: string; isOther: boolean; items: Array<Item> }>();
  for (const item of items) {
    const maker = makerOf(idOf(item));
    const key = maker ?? "other";
    const bucket = buckets.get(key) ?? {
      label: maker === undefined ? "Other" : MAKER_LABELS[maker],
      isOther: maker === undefined,
      items: [],
    };
    bucket.items.push(item);
    buckets.set(key, bucket);
  }
  const namedCount = [...buckets.values()].filter(({ isOther }) => !isOther).length;
  if (namedCount < 2) {
    return undefined;
  }
  const useOf = (group: ReadonlyArray<Item>): Use => {
    let count = 0;
    let lastAt = 0;
    for (const item of group) {
      const one = uses.get(idOf(item));
      if (one !== undefined) {
        count += one.count;
        lastAt = Math.max(lastAt, one.lastAt);
      }
    }
    return { count, lastAt };
  };
  return [...buckets.values()]
    .toSorted(
      (a, b) =>
        Number(a.isOther) - Number(b.isOther) ||
        compareUse(useOf(a.items), useOf(b.items)) ||
        compareNames(a.label, b.label),
    )
    .map(({ label, items: own }) => ({ label, items: own }));
}
