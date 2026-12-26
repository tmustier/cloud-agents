/**
 * Pure domain allowlist parsing, matching, child narrowing, and sandbox egress log types.
 */

export type EgressLogEntry = {
  id?: number;
  owner: string;
  agentId: string;
  ts: number;
  method: string;
  scheme: string;
  host: string;
  path: string;
  status: number;
  allowed: boolean;
  credential?: string;
  durationMs: number;
  bytes?: number;
};

export function connectEntry(
  owner: string,
  agentId: string,
  host: string,
  port: number,
  ts: number,
  status: number,
  bytes: number,
): EgressLogEntry {
  return {
    owner,
    agentId,
    ts,
    method: "CONNECT",
    scheme: "tcp",
    host,
    path: `:${port}`,
    status,
    allowed: status === 200,
    durationMs: Date.now() - ts,
    bytes,
  };
}

/**
 * Whether a browser sent the request, for a page it shows. Browsers add `sec-fetch-site` to HTTPS requests and
 * `origin` to WebSockets, and pages can neither set nor remove them; git, gh, curl and Node send neither. Any page may call these hosts, and `api.github.com`
 * lets every origin read its answers, so such a request must never carry the owner's credentials.
 */
export function isFromBrowser(headers: Headers): boolean {
  return headers.has("sec-fetch-site") || headers.has("origin");
}

/** What a sandbox sends in place of the owner's Cloudflare login, which only Egress holds. */
export const CLOUDFLARE_PLACEHOLDER = "Bearer set-by-cloud-agents";

const NAMED_WORKER =
  /\/workers\/(?:scripts|services|dispatch\/namespaces\/[^/]+\/scripts)\/([^/]+)/;

/**
 * Whether Egress should put the owner's Cloudflare login on a request. Uploads carry their own short-lived tokens,
 * so only the placeholder is replaced. A sandbox may read anything the login can. It may not change a Worker other
 * than a test copy of this one, since the live one is released by moving its branch. Changes that name no Worker,
 * such as to container applications, are limited only by what the login itself permits.
 */
export function wantsCloudflareLogin(request: Request): boolean {
  const url = new URL(request.url);
  if (
    url.protocol !== "https:" ||
    url.hostname !== "api.cloudflare.com" ||
    request.headers.get("authorization") !== CLOUDFLARE_PLACEHOLDER ||
    isFromBrowser(request.headers)
  ) {
    return false;
  }
  if (request.method === "GET" || request.method === "HEAD") {
    return true;
  }
  if (url.pathname.includes("/workers/domains") || url.pathname.includes("/workers/routes")) {
    return false;
  }
  const worker = NAMED_WORKER.exec(url.pathname)?.[1];
  return worker === undefined || worker.startsWith("cloud-agents-test-");
}

const VALID_DOMAIN_PATTERN =
  /^(\*|(\*\.)?[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*)$/;

/**
 * Validates and normalizes an allowlist of domain patterns (`example.com`, `*.example.com`, or `*`).
 * Throws an Error if any pattern is malformed.
 */
export function normalizeAllowedDomains(domains: ReadonlyArray<string>): Array<string> {
  const seen = new Set<string>();
  const result: Array<string> = [];
  for (const raw of domains) {
    const cleaned = raw.trim().toLowerCase().replace(/\.+$/, "");
    if (cleaned === "" || !VALID_DOMAIN_PATTERN.test(cleaned)) {
      throw new Error(`Invalid egress domain pattern: "${raw}"`);
    }
    if (!seen.has(cleaned)) {
      seen.add(cleaned);
      result.push(cleaned);
    }
  }
  return result;
}

/**
 * Matches a hostname against a single normalized allowlist pattern.
 * - `*` matches any host
 * - `*.example.com` matches subdomains (`api.example.com`, `a.b.example.com`) but not apex `example.com`
 * - `example.com` matches exact host `example.com`
 */
export function matchDomainPattern(host: string, pattern: string): boolean {
  const normalizedHost = host.trim().toLowerCase().replace(/\.+$/, "");
  if (normalizedHost === "") {
    return false;
  }
  if (pattern === "*") {
    return true;
  }
  if (pattern.startsWith("*.")) {
    const suffix = pattern.slice(1); // ".example.com"
    return normalizedHost.length > suffix.length && normalizedHost.endsWith(suffix);
  }
  return normalizedHost === pattern;
}

/**
 * Evaluates whether `host` is permitted under an optional allowlist.
 * `undefined` means unrestricted (logging only); an empty array `[]` denies all HTTP/HTTPS egress.
 */
export function isDomainAllowed(
  host: string,
  allowedDomains: ReadonlyArray<string> | undefined,
): boolean {
  if (allowedDomains === undefined) {
    return true;
  }
  for (const pattern of allowedDomains) {
    if (matchDomainPattern(host, pattern)) {
      return true;
    }
  }
  return false;
}

export function sandboxDomainAllowed(
  host: string,
  allowedDomains: ReadonlyArray<string> | undefined,
  deployment: Pick<Env, "CLOUD_AGENTS_DOMAIN" | "ACCESS_TEAM_DOMAIN">,
): boolean {
  const normalized = host.toLowerCase().replace(/\.+$/, "");
  return (
    ![deployment.CLOUD_AGENTS_DOMAIN, deployment.ACCESS_TEAM_DOMAIN].some(
      (domain) => domain && normalized === domain.trim().toLowerCase().replace(/\.+$/, ""),
    ) && isDomainAllowed(host, allowedDomains)
  );
}

/**
 * Ensures a child agent cannot widen its parent's egress allowlist.
 * - If parent is unrestricted (`undefined`), returns normalized child domains (or `undefined`).
 * - If parent has an allowlist and child omits `allowedDomains`, inherits the parent's allowlist.
 * - If both are specified, every child pattern must be permitted by the parent's allowlist.
 */
export function resolveChildAllowedDomains(
  parentAllowed: ReadonlyArray<string> | undefined,
  requested: ReadonlyArray<string> | undefined,
): Array<string> | undefined {
  if (parentAllowed === undefined) {
    return requested === undefined ? undefined : normalizeAllowedDomains(requested);
  }
  if (requested === undefined) {
    return [...parentAllowed];
  }
  const normalized = normalizeAllowedDomains(requested);
  for (const pattern of normalized) {
    if (!isPatternSubsetOf(pattern, parentAllowed)) {
      throw new Error(
        `Child allowlist domain "${pattern}" is not permitted by parent egress policy`,
      );
    }
  }
  return normalized;
}

function isPatternSubsetOf(pattern: string, parentAllowed: ReadonlyArray<string>): boolean {
  for (const parent of parentAllowed) {
    if (parent === "*" || parent === pattern) {
      return true;
    }
    if (parent.startsWith("*.")) {
      const suffix = parent.slice(1);
      if (pattern.startsWith("*.")) {
        const childBase = pattern.slice(2);
        if (childBase.endsWith(suffix)) {
          return true;
        }
      } else if (matchDomainPattern(pattern, parent)) {
        return true;
      }
    }
  }
  return false;
}

/**
 * Strips query parameters and truncates long paths so secrets in query strings are never logged.
 */
export function sanitizeEgressPath(url: URL): string {
  return url.pathname.slice(0, 256) || "/";
}
