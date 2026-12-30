import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { parseJsonObject } from "../src/parse.ts";

function lines(value: string) {
  return value.trim().split("\n").filter(Boolean);
}

function github() {
  const repo =
    process.env["CLOUD_AGENTS_REPO"] ||
    execFileSync("git", ["remote", "get-url", "origin"], { encoding: "utf8" })
      .trim()
      .replace(/^(?:https:\/\/github\.com\/|git@github\.com:)/, "")
      .replace(/\.git$/, "");
  return lines(
    execFileSync(
      "gh",
      [
        "api",
        "--paginate",
        `repos/${repo}/dependabot/alerts?state=open&per_page=100`,
        "--jq",
        `.[] | [ .number, .dependency.manifest_path, .dependency.package.name, .security_advisory.ghsa_id, (.security_advisory.cve_id // "none"), .security_vulnerability.severity, (.security_vulnerability.first_patched_version.identifier // "unpatched"), .security_advisory.updated_at ] | @tsv`,
      ],
      { encoding: "utf8" },
    ),
  );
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

const sources = {
  dependabot: github,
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
  await Promise.all(
    Object.entries(sources).map(async ([key, get]) => {
      try {
        const items = await get();
        if (!items.length && key !== "dependabot") {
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
  );
  report("exploited", exploited(read(next.dependabot) ?? [], read(next.cisa) ?? []));
  writeFileSync(`${file}.new`, JSON.stringify(next));
  renameSync(`${file}.new`, file);
}

if (import.meta.main) {
  await check();
}
