import type { EgressLogEntry } from "./egress-policy";

// agent-default (not a user rule): 2026-12-29 — Thomas chose not to log successful requests to package registries
// ("npm, pip and similar"); which hosts count as those is the agent's pick.
const PACKAGE_HOSTS = new Set([
  "registry.npmjs.org",
  "registry.yarnpkg.com",
  "pypi.org",
  "files.pythonhosted.org",
  "index.crates.io",
  "static.crates.io",
  "crates.io",
  "proxy.golang.org",
  "sum.golang.org",
  "rubygems.org",
  "index.rubygems.org",
  "repo.maven.apache.org",
  "repo1.maven.org",
]);

/** A package manager's download that went through, which the egress log leaves out. */
export function isPackageDownload({ host, allowed, status }: EgressLogEntry): boolean {
  return allowed && status >= 200 && status < 400 && PACKAGE_HOSTS.has(host.toLowerCase());
}

export async function logEgress(
  control: { recordEgress(entry: EgressLogEntry): Promise<void> },
  entry: EgressLogEntry,
): Promise<void> {
  // oxlint-disable-next-line no-console -- Cloudflare Workers Observability ingests structured JSON from console.log.
  console.log(JSON.stringify({ event: "sandbox_egress", ...entry }));
  if (!isPackageDownload(entry)) {
    await control.recordEgress(entry);
  }
}
