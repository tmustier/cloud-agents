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
  /** The answer's Content-Type, which decides whether the log leaves it out; it isn't kept. */
  contentType?: string;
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

/**
 * What the Antigravity CLI signs in to and asks its models from (antigravity.google/docs/business/networking). Google
 * allows a subscription only in the unmodified CLI, so these connections leave as the CLI made them: Cloudflare answers
 * TLS in a sandbox's place and adds `CF-Worker` to all a Worker fetches, which neither Egress nor the CLI can prevent.
 */
const ANTIGRAVITY_HOSTS: ReadonlySet<string> = new Set([
  "accounts.google.com",
  "oauth2.googleapis.com",
  "www.googleapis.com",
  "antigravity.google",
  "daily-cloudcode-pa.googleapis.com",
  "cloudcode-pa.googleapis.com",
  "aicode.googleapis.com",
  "antigravity-cli-auto-updater-974169037036.us-central1.run.app",
  "play.googleapis.com",
  "lh3.googleusercontent.com",
]);

/** Whether a connection to `host` is carried as bytes, so that Egress sees no request of it and adds nothing. */
export function leavesUntouched(host: string, port: number): boolean {
  return port === 443 && ANTIGRAVITY_HOSTS.has(host.toLowerCase().replace(/\.+$/, ""));
}

/** What a sandbox sends in place of the owner's Cloudflare login, which only Egress holds. */
export const CLOUDFLARE_PLACEHOLDER = "Bearer set-by-cloud-agents";

export const NO_DEPLOY_LOGIN =
  "The sandbox has no managed Cloudflare login (Settings → Platform keys → Add key → Cloudflare deploys).";

/** Only local denials are safe to repeat verbatim, not an upstream response that may echo credentials. */
export async function cloudflareReadError(response: Response, operation: string): Promise<string> {
  const body = await response.text();
  if (body.includes(NO_DEPLOY_LOGIN)) {
    return NO_DEPLOY_LOGIN;
  }
  if (
    body === "Blocked by sandbox egress allowlist: api.cloudflare.com" ||
    body === "Platform credentials cannot be routed"
  ) {
    return body;
  }
  return `${operation} failed (HTTP ${response.status}).`;
}

export function hasCloudflarePlaceholder(request: Request): boolean {
  return (
    new URL(request.url).origin === "https://api.cloudflare.com" &&
    request.headers.get("authorization") === CLOUDFLARE_PLACEHOLDER &&
    !isFromBrowser(request.headers)
  );
}

/** Whether `host` and `path` address Cloudflare's Workers Builds API. */
export function isCloudflareBuildsPath(host: string, path: string): boolean {
  return (
    host.toLowerCase().replace(/\.+$/, "") === "api.cloudflare.com" &&
    /^\/client\/v4\/accounts\/[^/]+\/builds(?:\/|$)/i.test(path)
  );
}

// agent-rule (not a user rule): 2026-12-30 — restrict sandbox Workers Builds requests to reads and retries.
/** Only read calls and build retries may use a sandbox secret against Cloudflare's Workers Builds API. */
export function buildsRequestAllowed(method: string, path: string): boolean {
  const upper = method.toUpperCase();
  if (upper === "GET" || upper === "HEAD") {
    return true;
  }
  if (upper !== "POST") {
    return false;
  }
  return (
    /^\/client\/v4\/accounts\/[a-f0-9]+\/builds\/builds\/[a-zA-Z0-9_-]+\/retry$/i.test(path) ||
    /^\/client\/v4\/accounts\/[a-f0-9]+\/builds\/workers\/[a-zA-Z0-9_-]+\/builds\/[a-zA-Z0-9_-]+\/retry$/i.test(
      path,
    ) ||
    /^\/client\/v4\/accounts\/[a-f0-9]+\/builds\/triggers\/[a-zA-Z0-9_-]+\/builds$/i.test(path)
  );
}

function decodePath(rawPath: string): string | undefined {
  const parts = rawPath.split("/");
  const decoded: Array<string> = [];
  for (const part of parts) {
    let segment: string;
    try {
      segment = decodeURIComponent(part);
    } catch {
      return undefined;
    }
    if (
      segment === "." ||
      segment === ".." ||
      segment.includes("/") ||
      segment.includes("\\") ||
      segment.includes("%")
    ) {
      return undefined;
    }
    for (let i = 0; i < segment.length; i++) {
      const code = segment.charCodeAt(i);
      if (code < 0x20 || code === 0x7f) {
        return undefined;
      }
    }
    decoded.push(segment);
  }
  return decoded.join("/").toLowerCase();
}

const GITHUB_PROTECTED_GRAPHQL_MUTATIONS =
  /\b(?:createCommitOnBranch|updateRef|updateRefs|createRef|deleteRef|createBranchProtectionRule|updateBranchProtectionRule|deleteBranchProtectionRule|createRepositoryRuleset|updateRepositoryRuleset|deleteRepositoryRuleset|updateRepository|deleteRepository|transferRepository|createDeployment|createEnvironment|updateEnvironment|deleteEnvironment|mergeBranch|mergePullRequest|updatePullRequestBranch|enablePullRequestAutoMerge)\b/i;

/** Strips GraphQL comments and string literals so operation/mutation field checks cannot be fooled by strings. */
function stripGraphQLCommentsAndStrings(query: string): string {
  return query
    .replaceAll(/"""[\s\S]*?"""/g, '""')
    .replaceAll(/"(?:\\.|[^"\\\r\n])*"/g, '""')
    .replaceAll(/#[^\r\n]*/g, "");
}

/** Whether `request` targets GitHub's GraphQL endpoint (`POST https://api.github.com/graphql`). */
export function isGitHubGraphQLRequest(method: string, host: string, path: string): boolean {
  return (
    method.toUpperCase() === "POST" &&
    host.toLowerCase().replace(/\.+$/, "") === "api.github.com" &&
    decodePath(path) === "/graphql"
  );
}

/**
 * Whether a GitHub GraphQL request from an unrelated sandbox could mutate a protected repository.
 * Fails closed on malformed JSON; allows read-only queries and non-git/non-protected mutations (e.g. PR/issue creation on other repos).
 */
export function isGitHubGraphQLWriteBlocked(
  bodyText: string,
  protectedRepos: ReadonlyArray<string>,
): boolean {
  if (protectedRepos.length === 0) {
    return false;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(bodyText);
  } catch {
    return true;
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    return true;
  }
  const query = "query" in parsed ? parsed.query : undefined;
  if (typeof query !== "string" || query.trim() === "") {
    return true;
  }
  const stripped = stripGraphQLCommentsAndStrings(query);
  if (!/\bmutation\b/i.test(stripped)) {
    return false;
  }
  if (GITHUB_PROTECTED_GRAPHQL_MUTATIONS.test(stripped)) {
    return true;
  }
  const lowerBody = bodyText.toLowerCase();
  return protectedRepos.some((repo) => {
    const target = repo.trim().toLowerCase();
    return target !== "" && lowerBody.includes(target);
  });
}

/** Whether `request` writes to `repo` on github.com or api.github.com. */
export function isGitHubWriteToRepo(
  method: string,
  host: string,
  path: string,
  search: string,
  repo: string,
): boolean {
  const normalizedHost = host.toLowerCase().replace(/\.+$/, "");
  const target = repo.trim().toLowerCase();
  if (target === "") {
    return false;
  }
  const upper = method.toUpperCase();
  const lowerPath = decodePath(path);
  if (normalizedHost === "github.com") {
    if (lowerPath === undefined) {
      return (
        upper !== "GET" ||
        new URLSearchParams(search).get("service")?.toLowerCase() === "git-receive-pack"
      );
    }
    const prefix = `/${target}`;
    const rest = lowerPath.startsWith(`${prefix}.git/`)
      ? lowerPath.slice(prefix.length + 4)
      : lowerPath.startsWith(`${prefix}/`)
        ? lowerPath.slice(prefix.length)
        : undefined;
    if (rest === undefined) {
      return false;
    }
    if (rest === "/git-receive-pack") {
      return true;
    }
    return (
      rest === "/info/refs" &&
      new URLSearchParams(search).get("service")?.toLowerCase() === "git-receive-pack"
    );
  }
  if (normalizedHost === "api.github.com") {
    if (upper === "GET" || upper === "HEAD") {
      return false;
    }
    if (lowerPath === undefined) {
      return true;
    }
    const prefix = `/repos/${target}`;
    return lowerPath === prefix || lowerPath.startsWith(`${prefix}/`);
  }
  return false;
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
