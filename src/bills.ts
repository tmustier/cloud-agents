import type { CloudflareBill, CloudflareRow } from "./cloudflare-costs";
import type { CostSettings } from "./cost-settings";
import type { SourceHome } from "./cost-sources";
import type { GitHubBill, GitHubRow } from "./github-costs";

/** What a provider with a key of its own, not a subscription, charges for a model on a day, at its list price. */
export type KeyRow = { day: string; model: string; agentId: string; cost: number };

/** A subscription with a fixed price, `provider` being `github` or a model provider's. */
export type PlanPrice = {
  provider: string;
  /** In dollars, as the owner entered it. */
  monthly?: number;
};

/**
 * `GET /bills?month=`: what the owner is charged for a calendar month. Days are UTC, `YYYY-MM-DD`. With `&kept` it
 * answers at once with what Control has, instead of asking providers first when that is old.
 */
export type Bills = {
  month: string;
  /** Those that can be asked for, oldest first. */
  months: Array<string>;
  /** The days of `month` up to today. */
  days: Array<string>;
  /** The first day anything is known of. */
  since?: string;
  /** From when builds and GitHub Actions are known by the agent whose push started them. */
  pushesSince?: number;
  /** Absent until the owner gives Control a key to read it. */
  cloudflare?: CloudflareBill;
  /** Absent until the owner gives Control a key to read it. */
  github?: GitHubBill;
  /** Increases in the estimated allocation cost of E2B runs, on the UTC day sampled. */
  e2b?: Array<{ day: string; agentId: string; cost: number }>;
  e2bUnavailable?: true;
  /** Sail's estimate for metered usage of this owner's agents, by UTC day. */
  sailbox?: {
    rows: Array<{ day: string; agentId: string; cost: number }>;
    readAt?: number;
    failed?: true;
  };
  keys: Array<KeyRow>;
  /**
   * What the agents used of models that a subscription covers, at the prices of the providers' APIs. This and the next
   * two are absent from bills that a device kept before 29 December 2026.
   */
  covered?: Array<{ day: string; agentId: string; cost: number }>;
  /** Every source in the rows above, and the project it counts for. */
  sources?: Array<SourceHome>;
  projects?: Array<CostProject>;
  plans: Array<PlanPrice>;
  /** Absent from a Worker of before 29 December 2026. */
  settings?: CostSettings;
  /** Whether a provider has to be asked for newer figures, which only an answer with `&kept` leaves out. */
  isOld?: true;
};

/** A project as costs are told apart by it. */
export type CostProject = { id: string; name: string; repo?: string };

/** What an agent has added to bills: `own` its own part, `below` that of the agents it started. */
export type Billed = {
  cloudflare?: { own: number; below: number };
  github?: { own: number; below: number; minutes: number };
};

export type { CloudflareRow, GitHubRow };

const MONTH = /^\d{4}-(?:0[1-9]|1[0-2])$/;

export const isMonth = (value: string): boolean => MONTH.test(value);

/** The days of `month` up to `today`. */
export function daysOf(month: string, today: string): Array<string> {
  const [year = 0, number = 1] = month.split("-").map(Number);
  const length = new Date(Date.UTC(year, number, 0)).getUTCDate();
  return Array.from(
    { length },
    (_, index) => `${month}-${String(index + 1).padStart(2, "0")}`,
  ).filter((day) => day <= today);
}

/** A price in dollars a month as the page sends it: a number, or null to take it away. */
export function parsePrice(value: unknown): number | null | undefined {
  return value === null || (typeof value === "number" && Number.isFinite(value) && value >= 0)
    ? value
    : undefined;
}
