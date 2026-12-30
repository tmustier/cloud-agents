import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { isJsonObject, parseJsonObject } from "../src/parse.ts";

// agent-default (not a user rule): 2026-12-30 — stay quiet during brief shared GitHub core quota exhaustion; report if still blocked past one full reset window.
const RATE_LIMIT_GRACE_MS = 2 * 60 * 60 * 1000;

function lines(value: string) {
  return value.trim().split("\n").filter(Boolean);
}

export interface ParsedHttp {
  status: number;
  headers: Record<string, string>;
  body: string;
}

export function parseHttpResponse(raw: string): ParsedHttp {
  const normalized = raw.replaceAll("\r\n", "\n");
  const separator = normalized.indexOf("\n\n");
  const head = separator === -1 ? normalized : normalized.slice(0, separator);
  const body = separator === -1 ? "" : normalized.slice(separator + 2);
  const headLines = head.split("\n");
  const statusLine = headLines[0] ?? "";
  const statusMatch = /^HTTP\/[\d.]+\s+(\d{3})\b/.exec(statusLine);
  if (!statusMatch?.[1]) {
    throw new Error(`Expected HTTP status line, got: ${statusLine.slice(0, 80)}`);
  }
  const headers: Record<string, string> = {};
  for (const line of headLines.slice(1)) {
    const colon = line.indexOf(":");
    if (colon === -1) {
      continue;
    }
    const name = line.slice(0, colon).trim().toLowerCase();
    const value = line.slice(colon + 1).trim();
    if (name) {
      headers[name] = value;
    }
  }
  return { status: Number(statusMatch[1]), headers, body };
}

export function isRateLimitedResponse(http: ParsedHttp, stderr: string): boolean {
  if (http.status !== 403 && http.status !== 429) {
    return false;
  }
  if (http.headers["x-ratelimit-remaining"] === "0") {
    return true;
  }
  return /rate limit/i.test(`${stderr}\n${http.body}`);
}

export function formatDependabotAlerts(rawJson: string): Array<string> {
  const parsed: unknown = JSON.parse(rawJson);
  if (!Array.isArray(parsed)) {
    throw new Error("Expected Dependabot alerts array");
  }
  return parsed.map((item) => {
    if (!isJsonObject(item)) {
      throw new Error("Expected Dependabot alert object");
    }
    const number = item["number"];
    const dep = isJsonObject(item["dependency"]) ? item["dependency"] : {};
    const pkg = isJsonObject(dep["package"]) ? dep["package"] : {};
    const advisory = isJsonObject(item["security_advisory"]) ? item["security_advisory"] : {};
    const vuln = isJsonObject(item["security_vulnerability"]) ? item["security_vulnerability"] : {};
    const patched = isJsonObject(vuln["first_patched_version"])
      ? vuln["first_patched_version"]
      : {};
    const manifest = typeof dep["manifest_path"] === "string" ? dep["manifest_path"] : "";
    const pkgName = typeof pkg["name"] === "string" ? pkg["name"] : "";
    const ghsa = typeof advisory["ghsa_id"] === "string" ? advisory["ghsa_id"] : "";
    const cve = typeof advisory["cve_id"] === "string" ? advisory["cve_id"] : "none";
    const severity = typeof vuln["severity"] === "string" ? vuln["severity"] : "";
    const firstPatched =
      typeof patched["identifier"] === "string" ? patched["identifier"] : "unpatched";
    const updatedAt = typeof advisory["updated_at"] === "string" ? advisory["updated_at"] : "";
    return [
      String(number ?? ""),
      manifest,
      pkgName,
      ghsa,
      cve,
      severity,
      firstPatched,
      updatedAt,
    ].join("\t");
  });
}

export type DependabotResult =
  | { kind: "ok"; items: Array<string>; etag?: string }
  | { kind: "not_modified" }
  | { kind: "rate_limited" };

function repoSlug() {
  return (
    process.env["CLOUD_AGENTS_REPO"] ||
    execFileSync("git", ["remote", "get-url", "origin"], { encoding: "utf8" })
      .trim()
      .replace(/^(?:https:\/\/github\.com\/|git@github\.com:)/, "")
      .replace(/\.git$/, "")
  );
}

function github(previousEtag?: string): DependabotResult {
  const repo = repoSlug();
  const endpoint = `repos/${repo}/dependabot/alerts?state=open&per_page=100`;
  const args = ["api", "-i"];
  if (previousEtag) {
    args.push("-H", `If-None-Match: ${previousEtag}`);
  }
  args.push(endpoint);
  const run = spawnSync("gh", args, { encoding: "utf8" });
  const stdout = run.stdout ?? "";
  const stderr = run.stderr ?? "";
  if (!stdout.startsWith("HTTP/")) {
    if (/rate limit/i.test(stderr)) {
      return { kind: "rate_limited" };
    }
    throw new Error(stderr.trim() || "gh api failed");
  }
  const http = parseHttpResponse(stdout);
  if (http.status === 304) {
    return { kind: "not_modified" };
  }
  if (isRateLimitedResponse(http, stderr)) {
    return { kind: "rate_limited" };
  }
  if (http.status !== 200) {
    throw new Error(`HTTP ${http.status}`);
  }
  const hasNext =
    typeof http.headers["link"] === "string" && /rel="next"/.test(http.headers["link"]);
  if (hasNext) {
    const paginated = execFileSync(
      "gh",
      [
        "api",
        "--paginate",
        endpoint,
        "--jq",
        `.[] | [ .number, .dependency.manifest_path, .dependency.package.name, .security_advisory.ghsa_id, (.security_advisory.cve_id // "none"), .security_vulnerability.severity, (.security_vulnerability.first_patched_version.identifier // "unpatched"), .security_advisory.updated_at ] | @tsv`,
      ],
      { encoding: "utf8" },
    );
    return { kind: "ok", items: lines(paginated) };
  }
  const etag = http.headers["etag"];
  const items = formatDependabotAlerts(http.body);
  return etag ? { kind: "ok", items, etag } : { kind: "ok", items };
}

async function feed(url: string) {
  const response = await fetch(url);
  if (!response.ok) {
    throw new Error(`HTTP ${response.status}`);
  }
  return response.text();
}

async function json(url: string, query: string) {
  return lines(execFileSync("jq", ["-er", query], { input: await feed(url), encoding: "utf8" }));
}

export function bulletins(xml: string) {
  return Array.from(xml.matchAll(/<item\b[^>]*>([\s\S]*?)<\/item>/g), ([, item]) => {
    const link = item?.match(/<link>(https:\/\/[^<\s]+)<\/link>/)?.[1];
    if (!link) {
      throw new Error("Expected bulletin link");
    }
    return link;
  });
}

const publicSources = {
  cisa: () =>
    json(
      "https://www.cisa.gov/sites/default/files/feeds/known_exploited_vulnerabilities.json",
      ".vulnerabilities[].cveID",
    ),
  debian: async () => bulletins(await feed("https://www.debian.org/security/dsa-long")),
  node: async () => bulletins(await feed("https://nodejs.org/en/feed/vulnerability.xml")),
  go: () => json("https://go.dev/dl/?mode=json", ".[] | select(.stable) | .version"),
  chrome: () =>
    json(
      "https://versionhistory.googleapis.com/v1/chrome/platforms/linux/channels/stable/versions?pageSize=1",
      ".versions[].version",
    ),
  chromeBulletins: () =>
    json(
      "https://chromereleases.googleblog.com/feeds/posts/default?alt=json&max-results=30",
      '.feed.entry[] | select(.title."$t"=="Stable Channel Update for Desktop") | [.id."$t",.updated."$t"] | @tsv',
    ),
  pillow: () => json("https://pypi.org/pypi/pillow/json", ".info.version"),
};

export function changes(
  previous: Array<string> | undefined,
  current: Array<string>,
  baseline: boolean,
) {
  if (!previous && baseline) {
    return [];
  }
  const seen = new Set(previous);
  return current.filter((value) => !seen.has(value));
}

export function exploited(alerts: Array<string>, catalog: Array<string>) {
  const ids = new Set(catalog);
  return alerts.filter((alert) => ids.has(alert.split("\t")[4] ?? ""));
}

export function shouldAlertRateLimit(
  rateLimitedSince: number | undefined,
  nowMs: number,
  graceMs = RATE_LIMIT_GRACE_MS,
): boolean {
  return rateLimitedSince !== undefined && nowMs - rateLimitedSince >= graceMs;
}

function read(value: unknown): Array<string> | undefined {
  if (value === undefined) {
    return undefined;
  }
  if (!Array.isArray(value) || !value.every((v: unknown) => typeof v === "string")) {
    throw new Error("Invalid notice state");
  }
  return value;
}

async function check() {
  const dir = ".wrangler/security-notices";
  mkdirSync(dir, { recursive: true });
  const file = `${dir}/state.json`;
  const state = existsSync(file) ? parseJsonObject(readFileSync(file, "utf8")) : {};
  const next = { ...state };
  const nowMs = Date.now();
  const report = (key: string, items: Array<string>) => {
    const added = changes(
      read(state[key]),
      items,
      key !== "dependabot" && key !== "exploited" && !state[`${key}Failed`],
    );
    if (added.length) {
      process.stdout.write(`${key}: ${added.join(", ")}\n`);
    }
    next[key] = items;
  };

  const checkDependabot = async () => {
    try {
      const previous = read(state["dependabot"]);
      const previousEtag =
        previous !== undefined && typeof state["dependabotEtag"] === "string"
          ? state["dependabotEtag"]
          : undefined;
      const result = github(previousEtag);
      if (result.kind === "not_modified") {
        delete next["dependabotFailed"];
        delete next["dependabotRateLimitedSince"];
        return;
      }
      if (result.kind === "rate_limited") {
        const since =
          typeof state["dependabotRateLimitedSince"] === "number"
            ? state["dependabotRateLimitedSince"]
            : nowMs;
        next["dependabotRateLimitedSince"] = since;
        if (shouldAlertRateLimit(since, nowMs) && !state["dependabotFailed"]) {
          process.stdout.write("dependabot: feed failed; check this source\n");
          next["dependabotFailed"] = true;
        }
        return;
      }
      report("dependabot", result.items);
      if (result.etag) {
        next["dependabotEtag"] = result.etag;
      } else {
        delete next["dependabotEtag"];
      }
      delete next["dependabotFailed"];
      delete next["dependabotRateLimitedSince"];
    } catch {
      if (!state["dependabotFailed"]) {
        process.stdout.write("dependabot: feed failed; check this source\n");
      }
      next["dependabotFailed"] = true;
    }
  };

  await Promise.all([
    checkDependabot(),
    ...Object.entries(publicSources).map(async ([key, get]) => {
      try {
        const items = await get();
        if (!items.length) {
          throw new Error("Empty feed");
        }
        report(key, items);
        delete next[`${key}Failed`];
      } catch {
        if (!state[`${key}Failed`]) {
          process.stdout.write(`${key}: feed failed; check this source\n`);
        }
        next[`${key}Failed`] = true;
      }
    }),
  ]);
  report("exploited", exploited(read(next["dependabot"]) ?? [], read(next["cisa"]) ?? []));
  writeFileSync(`${file}.new`, JSON.stringify(next));
  renameSync(`${file}.new`, file);
}

if (import.meta.main) {
  await check();
}
