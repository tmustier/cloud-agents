import type { CloudflareBill, CloudflareRow } from "./cloudflare-costs";
import type { CostKpis } from "./cost-alert";
import type { CostSettings } from "./cost-settings";
import type { SourceHome } from "./cost-sources";
import type { GitHubBill, GitHubRow } from "./github-costs";

export type KeyRow = { day: string; model: string; agentId: string; cost: number };

export type PlanPrice = {
  provider: string;
  monthly?: number;
};

export type Bills = {
  month: string;
  months: Array<string>;
  days: Array<string>;
  since?: string;
  pushesSince?: number;
  cloudflare?: CloudflareBill;
  /** The last whole day of Cloudflare against how much agents worked, in the month shown. */
  measures?: CostKpis;
  github?: GitHubBill;
  e2b?: Array<{ day: string; agentId: string; cost: number }>;
  e2bUnavailable?: true;
  sailbox?: {
    rows: Array<{ day: string; agentId: string; cost: number }>;
    readAt?: number;
    failed?: true;
  };
  keys: Array<KeyRow>;
  covered?: Array<{ day: string; agentId: string; cost: number }>;
  sources?: Array<SourceHome>;
  projects?: Array<CostProject>;
  plans: Array<PlanPrice>;
  settings?: CostSettings;
  isOld?: true;
};

export type CostProject = { id: string; name: string; repo?: string };

export type Billed = {
  cloudflare?: { own: number; below: number };
  github?: { own: number; below: number; minutes: number };
};

export type { CloudflareRow, GitHubRow };

const MONTH = /^\d{4}-(?:0[1-9]|1[0-2])$/;

export const isMonth = (value: string): boolean => MONTH.test(value);

export function daysOf(month: string, today: string): Array<string> {
  const [year = 0, number = 1] = month.split("-").map(Number);
  const length = new Date(Date.UTC(year, number, 0)).getUTCDate();
  return Array.from(
    { length },
    (_, index) => `${month}-${String(index + 1).padStart(2, "0")}`,
  ).filter((day) => day <= today);
}

export function parsePrice(value: unknown): number | null | undefined {
  return value === null || (typeof value === "number" && Number.isFinite(value) && value >= 0)
    ? value
    : undefined;
}
