import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import type { JsonObject } from "@earendil-works/pi-durable";
import { isJsonObject, parseJsonObject } from "../src/parse.ts";

// agent-default (not a user rule): 2026-12-30 — conservative thresholds chosen above normal daily baseline to stay silent unless real probing or abuse occurs.
const DEFAULT_LOOKBACK_MS = 24 * 60 * 60 * 1000;
const MAX_ACCESS_LOOKBACK_MS = 6 * 24 * 60 * 60 * 1000;
const AUTH_SURGE_TOTAL = 100;
const AUTH_SURGE_SENSITIVE = 20;
// agent-default (not a user rule): 2026-12-31 — Cloudflare ASN 13335 generates routine internal GET / probes and test-copy /model-proxy/ retries; require a much larger burst before alerting.
const CLOUDFLARE_ASN = 13_335;
const INTERNAL_AUTH_SURGE_TOTAL = 500;
const VOLUME_SPIKE_RATIO = 5;
const VOLUME_SPIKE_MIN_REQUESTS = 5000;
const NEW_WORKER_MIN_REQUESTS = 1000;
const VOLUME_HISTORY_DAYS = 7;
const VOLUME_MIN_BASELINE_DAYS = 3;

const SCANNER_PATH_RE =
  /(?:^|\/)(?:\.env(?:\.|$)|\.git(?:\/|$)|\.aws(?:\/|$)|wp-login\.php$|wp-admin(?:\/|$)|phpinfo\.php$|xmlrpc\.php$|actuator(?:\/|$)|cgi-bin(?:\/|$))/i;

const SENSITIVE_PATH_RE = /^\/(?:model-proxy|api|connectors|slack|cloudflare)\//i;

export interface AccessFailureGroup {
  count: number;
  appId: string;
  identityProvider: string;
  country: string;
}

export interface OriginStatusRow {
  status: number;
  url: string;
  count: number;
  asn?: number | null;
}

export interface PerimeterFinding {
  kind: string;
  detail: string;
}

export function isIgnoredWorker(scriptName: string): boolean {
  return !scriptName || scriptName === "__unknown__" || scriptName.startsWith("cloud-agents-test-");
}

export function median(values: ReadonlyArray<number>): number {
  if (!values.length) {
    return 0;
  }
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) {
    return sorted[mid] ?? 0;
  }
  return ((sorted[mid - 1] ?? 0) + (sorted[mid] ?? 0)) / 2;
}

export function detectAccessFindings(
  groups: ReadonlyArray<AccessFailureGroup>,
): Array<PerimeterFinding> {
  return groups
    .filter((g) => g.count > 0)
    .sort((a, b) => b.count - a.count)
    .map((g) => ({
      kind: "access-login-failed",
      detail: `${g.count}x app=${g.appId || "unknown"} idp=${g.identityProvider || "unknown"} country=${g.country || "unknown"}`,
    }));
}

export function detectOriginFindings(
  origin: string,
  rows: ReadonlyArray<OriginStatusRow>,
): Array<PerimeterFinding> {
  const findings: Array<PerimeterFinding> = [];
  let externalAuthFailures = 0;
  let externalSensitiveAuthFailures = 0;
  let internalAuthFailures = 0;
  const scannerHits = new Map<string, number>();

  for (const row of rows) {
    if (row.count <= 0) {
      continue;
    }
    let pathname: string;
    try {
      pathname = new URL(row.url).pathname;
    } catch {
      continue;
    }
    if (SCANNER_PATH_RE.test(pathname)) {
      const key = `${pathname} (${row.status})`;
      scannerHits.set(key, (scannerHits.get(key) ?? 0) + row.count);
    }
    if (row.status === 401 || row.status === 403) {
      if (row.asn === CLOUDFLARE_ASN) {
        internalAuthFailures += row.count;
      } else {
        externalAuthFailures += row.count;
        if (SENSITIVE_PATH_RE.test(pathname)) {
          externalSensitiveAuthFailures += row.count;
        }
      }
    }
  }

  for (const [pathStatus, count] of [...scannerHits.entries()].sort((a, b) => b[1] - a[1])) {
    findings.push({
      kind: "origin-scanner-probe",
      detail: `${origin} ${pathStatus} x${count}`,
    });
  }
  if (externalAuthFailures >= AUTH_SURGE_TOTAL) {
    findings.push({
      kind: "origin-auth-surge",
      detail: `${origin} ${externalAuthFailures} external HTTP 401/403 responses`,
    });
  }
  if (externalSensitiveAuthFailures >= AUTH_SURGE_SENSITIVE) {
    findings.push({
      kind: "origin-sensitive-auth",
      detail: `${origin} ${externalSensitiveAuthFailures} external HTTP 401/403 responses on API/proxy/webhook paths`,
    });
  }
  if (internalAuthFailures >= INTERNAL_AUTH_SURGE_TOTAL) {
    findings.push({
      kind: "origin-internal-auth-surge",
      detail: `${origin} ${internalAuthFailures} Cloudflare-ASN HTTP 401/403 responses`,
    });
  }
  return findings;
}

export interface VolumeCheckResult {
  findings: Array<PerimeterFinding>;
  nextHistory: Record<string, Array<number>>;
}

export function detectVolumeFindings(
  history: Record<string, Array<number>>,
  counts: Record<string, number>,
  hasBaseline: boolean,
): VolumeCheckResult {
  const findings: Array<PerimeterFinding> = [];
  const nextHistory: Record<string, Array<number>> = {};

  for (const [name, series] of Object.entries(history)) {
    nextHistory[name] = [...series];
  }

  for (const [scriptName, requests] of Object.entries(counts)) {
    if (isIgnoredWorker(scriptName)) {
      continue;
    }
    const prior = history[scriptName] ?? [];
    if (prior.length >= VOLUME_MIN_BASELINE_DAYS) {
      const base = median(prior);
      const ratio = base > 0 ? requests / base : Number.POSITIVE_INFINITY;
      if (requests >= VOLUME_SPIKE_MIN_REQUESTS && ratio >= VOLUME_SPIKE_RATIO) {
        findings.push({
          kind: "worker-volume-spike",
          detail: `${scriptName} ${requests} reqs/day (median ${Math.round(base)}, ${base > 0 ? `${ratio.toFixed(1)}x` : "new"})`,
        });
      }
    } else if (hasBaseline && prior.length === 0 && requests >= NEW_WORKER_MIN_REQUESTS) {
      findings.push({
        kind: "worker-new-high-volume",
        detail: `${scriptName} ${requests} reqs/day (previously unseen)`,
      });
    }
    nextHistory[scriptName] = [...prior, requests].slice(-VOLUME_HISTORY_DAYS);
  }

  return { findings, nextHistory };
}

export function yesterdayUtc(now: Date): string {
  const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - 1));
  return d.toISOString().slice(0, 10);
}

function analyticsHeaders(): Headers {
  const headers = new Headers({ "Content-Type": "application/json" });
  const token = process.env["CLOUDFLARE_ANALYTICS_TOKEN"];
  // Inside cloud-agents sandboxes, Egress injects the real token on api.cloudflare.com/client/v4/graphql/.
  if (token && process.env["GH_TOKEN"] !== "added-by-egress") {
    headers.set("Authorization", `Bearer ${token}`);
  }
  return headers;
}

async function queryGraphql(query: string): Promise<JsonObject> {
  const response = await fetch("https://api.cloudflare.com/client/v4/graphql/", {
    method: "POST",
    headers: analyticsHeaders(),
    body: JSON.stringify({ query }),
  });
  if (!response.ok) {
    throw new Error(`GraphQL HTTP ${response.status}`);
  }
  const parsed: unknown = await response.json();
  if (!isJsonObject(parsed)) {
    throw new Error("Expected GraphQL JSON object");
  }
  const errors = parsed["errors"];
  if (Array.isArray(errors) && errors.length > 0) {
    const first = isJsonObject(errors[0]) ? errors[0]["message"] : undefined;
    throw new Error(typeof first === "string" ? first : "GraphQL error");
  }
  const data = parsed["data"];
  if (!isJsonObject(data)) {
    throw new Error("Missing GraphQL data");
  }
  return data;
}

async function fetchAccessFailures(
  accountId: string,
  fromIso: string,
  toIso: string,
): Promise<Array<AccessFailureGroup>> {
  const data = await queryGraphql(
    `query { viewer { accounts(filter: {accountTag: ${JSON.stringify(accountId)}}) { accessLoginRequestsAdaptiveGroups(limit: 50, filter: {datetime_geq: ${JSON.stringify(fromIso)}, datetime_lt: ${JSON.stringify(toIso)}, isSuccessfulLogin: 0}) { count dimensions { appId identityProvider country } } } } }`,
  );
  const viewer = isJsonObject(data["viewer"]) ? data["viewer"] : undefined;
  const accounts = viewer && Array.isArray(viewer["accounts"]) ? viewer["accounts"] : [];
  const account = isJsonObject(accounts[0]) ? accounts[0] : undefined;
  const groups =
    account && Array.isArray(account["accessLoginRequestsAdaptiveGroups"])
      ? account["accessLoginRequestsAdaptiveGroups"]
      : [];
  const out: Array<AccessFailureGroup> = [];
  for (const raw of groups) {
    if (!isJsonObject(raw)) {
      continue;
    }
    const count = typeof raw["count"] === "number" ? raw["count"] : 0;
    const dims = isJsonObject(raw["dimensions"]) ? raw["dimensions"] : {};
    out.push({
      count,
      appId: typeof dims["appId"] === "string" ? dims["appId"] : "",
      identityProvider:
        typeof dims["identityProvider"] === "string" ? dims["identityProvider"] : "",
      country: typeof dims["country"] === "string" ? dims["country"] : "",
    });
  }
  return out;
}

async function fetchWorkerVolume(accountId: string, day: string): Promise<Record<string, number>> {
  const data = await queryGraphql(
    `query { viewer { accounts(filter: {accountTag: ${JSON.stringify(accountId)}}) { workersInvocationsAdaptive(limit: 500, filter: {date: ${JSON.stringify(day)}}) { sum { requests } dimensions { scriptName } } } } }`,
  );
  const viewer = isJsonObject(data["viewer"]) ? data["viewer"] : undefined;
  const accounts = viewer && Array.isArray(viewer["accounts"]) ? viewer["accounts"] : [];
  const account = isJsonObject(accounts[0]) ? accounts[0] : undefined;
  const rows =
    account && Array.isArray(account["workersInvocationsAdaptive"])
      ? account["workersInvocationsAdaptive"]
      : [];
  const totals: Record<string, number> = {};
  for (const raw of rows) {
    if (!isJsonObject(raw)) {
      continue;
    }
    const dims = isJsonObject(raw["dimensions"]) ? raw["dimensions"] : {};
    const sum = isJsonObject(raw["sum"]) ? raw["sum"] : {};
    const scriptName = typeof dims["scriptName"] === "string" ? dims["scriptName"] : "";
    const requests = typeof sum["requests"] === "number" ? sum["requests"] : 0;
    if (!scriptName || isIgnoredWorker(scriptName)) {
      continue;
    }
    totals[scriptName] = (totals[scriptName] ?? 0) + requests;
  }
  return totals;
}

async function fetchOriginStatusRows(
  accountId: string,
  apiToken: string,
  service: string,
  origin: string,
  fromMs: number,
  toMs: number,
): Promise<Array<OriginStatusRow>> {
  const normalizedOrigin = origin.endsWith("/") ? origin : `${origin}/`;
  const response = await fetch(
    `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(accountId)}/workers/observability/telemetry/query`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        queryId: `security-perimeter-${Date.now()}`,
        view: "calculations",
        timeframe: { from: fromMs, to: toMs },
        parameters: {
          calculations: [{ operator: "count" }],
          groupBys: [
            { type: "number", value: "$workers.event.response.status" },
            { type: "string", value: "$workers.event.request.url" },
            { type: "number", value: "$workers.event.request.cf.asn" },
          ],
          filters: [
            { key: "$metadata.service", operation: "eq", type: "string", value: service },
            { key: "$workers.event.response.status", operation: "gte", type: "number", value: 400 },
            {
              key: "$workers.event.request.url",
              operation: "starts_with",
              type: "string",
              value: normalizedOrigin,
            },
          ],
        },
      }),
    },
  );
  if (!response.ok) {
    throw new Error(`Observability HTTP ${response.status}`);
  }
  const parsed: unknown = await response.json();
  if (!isJsonObject(parsed) || parsed["success"] !== true) {
    throw new Error("Observability query failed");
  }
  const result = isJsonObject(parsed["result"]) ? parsed["result"] : undefined;
  const calcs = result && Array.isArray(result["calculations"]) ? result["calculations"] : [];
  const first = isJsonObject(calcs[0]) ? calcs[0] : undefined;
  const aggregates = first && Array.isArray(first["aggregates"]) ? first["aggregates"] : [];
  const out: Array<OriginStatusRow> = [];
  for (const agg of aggregates) {
    if (!isJsonObject(agg)) {
      continue;
    }
    const groups = Array.isArray(agg["groups"]) ? agg["groups"] : [];
    const g0 = isJsonObject(groups[0]) ? groups[0]["value"] : undefined;
    const g1 = isJsonObject(groups[1]) ? groups[1]["value"] : undefined;
    const g2 = isJsonObject(groups[2]) ? groups[2]["value"] : undefined;
    const count = typeof agg["count"] === "number" ? agg["count"] : 0;
    if (typeof g0 === "number" && typeof g1 === "string") {
      out.push({
        status: g0,
        url: g1,
        count,
        asn: typeof g2 === "number" ? g2 : null,
      });
    }
  }
  return out;
}

function readVolumeHistory(value: unknown) {
  if (!isJsonObject(value)) {
    return {};
  }
  const out: Record<string, Array<number>> = {};
  for (const [k, v] of Object.entries(value)) {
    if (Array.isArray(v) && v.every((n): n is number => typeof n === "number")) {
      out[k] = [...v];
    }
  }
  return out;
}

function parseArgs(argv: ReadonlyArray<string>) {
  const origins: Array<string> = [];
  let stateFile = ".wrangler/security-perimeter/state.json";
  let service = process.env["CLOUD_AGENTS_WORKER"] || "cloud-agents";
  let baseline = false;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--origin" && argv[i + 1]) {
      origins.push(argv[++i] ?? "");
    } else if (arg === "--state" && argv[i + 1]) {
      stateFile = argv[++i] ?? stateFile;
    } else if (arg === "--service" && argv[i + 1]) {
      service = argv[++i] ?? service;
    } else if (arg === "--baseline") {
      baseline = true;
    }
  }
  if (!origins.length && process.env["CLOUD_AGENTS_ORIGINS"]) {
    for (const part of process.env["CLOUD_AGENTS_ORIGINS"].split(",")) {
      const trimmed = part.trim();
      if (trimmed) {
        origins.push(trimmed);
      }
    }
  }
  return { origins, stateFile, service, baseline };
}

async function run() {
  const { origins, stateFile, service, baseline } = parseArgs(process.argv.slice(2));
  const accountId = process.env["CLOUDFLARE_ACCOUNT_ID"];
  if (!accountId) {
    throw new Error("CLOUDFLARE_ACCOUNT_ID is required");
  }
  const apiToken = process.env["CLOUDFLARE_API_TOKEN"];

  mkdirSync(dirname(stateFile), { recursive: true });
  const state = existsSync(stateFile) ? parseJsonObject(readFileSync(stateFile, "utf8")) : {};
  const next = { ...state };
  const now = new Date();
  const nowMs = now.getTime();
  const lastMs = typeof state["lastCheckedMs"] === "number" ? state["lastCheckedMs"] : undefined;
  const fromMs = lastMs
    ? Math.max(lastMs, nowMs - MAX_ACCESS_LOOKBACK_MS)
    : nowMs - DEFAULT_LOOKBACK_MS;
  const findings: Array<PerimeterFinding> = [];

  const recordError = (key: string) => {
    if (!state[`${key}Failed`]) {
      findings.push({ kind: key, detail: "source failed; check this check" });
    }
    next[`${key}Failed`] = true;
  };

  let allSucceeded = true;

  try {
    const failures = await fetchAccessFailures(
      accountId,
      new Date(fromMs).toISOString(),
      now.toISOString(),
    );
    if (!baseline) {
      findings.push(...detectAccessFindings(failures));
    }
    delete next["accessFailed"];
  } catch {
    allSucceeded = false;
    recordError("access");
  }

  try {
    const day = yesterdayUtc(now);
    if (state["lastVolumeDay"] !== day) {
      const counts = await fetchWorkerVolume(accountId, day);
      const history = readVolumeHistory(state["volumeHistory"]);
      const hasBaseline = typeof state["lastVolumeDay"] === "string";
      const result = detectVolumeFindings(history, counts, hasBaseline);
      if (!baseline) {
        findings.push(...result.findings);
      }
      next["volumeHistory"] = result.nextHistory;
      next["lastVolumeDay"] = day;
    }
    delete next["volumeFailed"];
  } catch {
    allSucceeded = false;
    recordError("volume");
  }

  if (origins.length > 0 && apiToken) {
    for (const origin of origins) {
      const key = `probes:${origin}`;
      try {
        const rows = await fetchOriginStatusRows(
          accountId,
          apiToken,
          service,
          origin,
          fromMs,
          nowMs,
        );
        if (!baseline) {
          findings.push(...detectOriginFindings(origin, rows));
        }
        delete next[`${key}Failed`];
      } catch {
        allSucceeded = false;
        recordError(key);
      }
    }
  }

  if (allSucceeded) {
    next["lastCheckedMs"] = nowMs;
  }

  writeFileSync(`${stateFile}.new`, JSON.stringify(next));
  renameSync(`${stateFile}.new`, stateFile);

  for (const finding of findings) {
    process.stdout.write(`${finding.kind}: ${finding.detail}\n`);
  }
}

if (import.meta.main) {
  await run();
}
