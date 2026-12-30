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

// agent-default (not a user rule): 2026-12-30 — Thomas chose not to log Chrome's own background calls; which hosts
// Chrome calls without the agent asking is the agent's pick.
const CHROME_HOSTS = new Set([
  "content-autofill.googleapis.com",
  "optimizationguide-pa.googleapis.com",
  "safebrowsing.googleapis.com",
  "update.googleapis.com",
  "clientservices.googleapis.com",
  "clients2.google.com",
  "clients2.googleusercontent.com",
  "chromewebstore.googleapis.com",
  "android.clients.google.com",
]);
const isChromeHost = (name: string) => CHROME_HOSTS.has(name) || name.endsWith(".gvt1.com");

// agent-default (not a user rule): 2026-12-30 — Thomas chose not to log successful GETs of static files (images,
// scripts, styles, fonts and map tiles); which path endings and content types count as those is the agent's pick.
const STATIC_FILE =
  /\.(?:png|jpe?g|gif|webp|avif|svg|ico|bmp|js|mjs|css|map|woff2?|ttf|otf|eot|pbf|mvt)$/i;
const STATIC_TYPE =
  /^(?:image\/|font\/|text\/css|text\/javascript|application\/(?:x-)?javascript|application\/vnd\.mapbox-vector-tile|application\/(?:x-)?font-)/i;

const isStatic = (path: string, contentType: string | undefined) =>
  STATIC_FILE.test(path.split("?")[0] ?? "") || STATIC_TYPE.test(contentType?.trim() ?? "");

const TEST_COPY = /^cloud-agents-test-[a-z0-9-]+\.[a-z0-9-]+\.workers\.dev$/;

/**
 * A request that went through and that Thomas chose to keep out of the egress log: a package manager's download, one
 * to an agent's own test copy, Chrome's own background call, or a GET of a static file. Failed and denied ones stay.
 */
export function isLeftOut({
  host,
  path,
  method,
  allowed,
  status,
  contentType,
}: EgressLogEntry): boolean {
  const name = host.toLowerCase();
  if (!allowed) {
    return false;
  }
  if (TEST_COPY.test(name) && (status === 101 || (status >= 200 && status < 400))) {
    return true;
  }
  if (status < 200 || status >= 400) {
    return false;
  }
  return (
    PACKAGE_HOSTS.has(name) ||
    isChromeHost(name) ||
    (method === "GET" && isStatic(path, contentType))
  );
}

export async function logEgress(
  control: { recordEgress(entry: EgressLogEntry): Promise<void> },
  entry: EgressLogEntry,
): Promise<void> {
  // oxlint-disable-next-line no-console -- Cloudflare Workers Observability ingests structured JSON from console.log.
  console.log(JSON.stringify({ event: "sandbox_egress", ...entry }));
  if (!isLeftOut(entry)) {
    await control.recordEgress(entry);
  }
}
