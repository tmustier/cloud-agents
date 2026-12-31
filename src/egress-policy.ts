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
  if (host.toLowerCase().replace(/\.+$/, "") !== "api.cloudflare.com") {
    return false;
  }
  const segments = decodePathSegments(path);
  if (segments === undefined) {
    return /^\/+client\/+v4\/+accounts\//i.test(path) || /builds/i.test(path);
  }
  return (
    segments.length >= 5 &&
    segments[0] === "client" &&
    segments[1] === "v4" &&
    segments[2] === "accounts" &&
    segments[4] === "builds"
  );
}

// agent-rule (not a user rule): 2026-12-30 — restrict sandbox Workers Builds requests to reads and retries.
/** Only read calls and build retries may use a sandbox secret against Cloudflare's Workers Builds API. */
export function buildsRequestAllowed(method: string, path: string): boolean {
  const normalized = decodePath(path);
  if (normalized === undefined) {
    return false;
  }
  const upper = method.toUpperCase();
  if (upper === "GET" || upper === "HEAD") {
    return true;
  }
  if (upper !== "POST") {
    return false;
  }
  return (
    /^\/client\/v4\/accounts\/[a-f0-9]+\/builds\/builds\/[a-z0-9_-]+\/retry$/i.test(normalized) ||
    /^\/client\/v4\/accounts\/[a-f0-9]+\/builds\/workers\/[a-z0-9_-]+\/builds\/[a-z0-9_-]+\/retry$/i.test(
      normalized,
    )
  );
}

function decodePathSegments(rawPath: string): Array<string> | undefined {
  const parts = rawPath.split("/");
  const segments: Array<string> = [];
  for (const part of parts) {
    if (part === "") {
      continue;
    }
    let segment: string;
    try {
      segment = decodeURIComponent(part);
    } catch {
      return undefined;
    }
    if (
      segment === "" ||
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
    segments.push(segment.toLowerCase());
  }
  return segments;
}

function decodePath(rawPath: string): string | undefined {
  const segments = decodePathSegments(rawPath);
  return segments === undefined ? undefined : `/${segments.join("/")}`;
}

const ALLOWED_GITHUB_GRAPHQL_MUTATIONS = new Set([
  "createPullRequest",
  "updatePullRequest",
  "closePullRequest",
  "reopenPullRequest",
  "markPullRequestReadyForReview",
  "convertPullRequestToDraft",
  "addPullRequestReview",
  "submitPullRequestReview",
  "dismissPullRequestReview",
  "addPullRequestReviewComment",
  "addPullRequestReviewThread",
  "resolveReviewThread",
  "unresolveReviewThread",
  "addComment",
  "updateIssueComment",
  "deleteIssueComment",
  "createIssue",
  "updateIssue",
  "closeIssue",
  "reopenIssue",
  "addLabelsToLabelable",
  "removeLabelsFromLabelable",
  "addAssigneesToAssignable",
  "removeAssigneesFromAssignable",
  "addReaction",
  "removeReaction",
  "createDiscussion",
  "addDiscussionComment",
  "deleteDiscussionComment",
]);

const GRAPHQL_PUNCTUATORS = new Set([
  "!",
  "$",
  "&",
  "(",
  ")",
  ":",
  "=",
  "@",
  "[",
  "]",
  "{",
  "|",
  "}",
]);

/** Single-pass GraphQL lexer matching spec comment/string precedence so `# """` cannot hide mutations. */
function tokenizeGraphQL(query: string): Array<string> | undefined {
  const tokens: Array<string> = [];
  let i = 0;
  while (i < query.length) {
    const ch = query[i] ?? "";
    if (ch === " " || ch === "\t" || ch === "\r" || ch === "\n" || ch === "," || ch === "\uFEFF") {
      i += 1;
      continue;
    }
    if (ch === "#") {
      while (i < query.length && query[i] !== "\n" && query[i] !== "\r") {
        i += 1;
      }
      continue;
    }
    if (query.startsWith('"""', i)) {
      i += 3;
      let closed = false;
      while (i < query.length) {
        if (query.startsWith(String.raw`\"""`, i)) {
          i += 4;
          continue;
        }
        if (query.startsWith('"""', i)) {
          i += 3;
          closed = true;
          break;
        }
        i += 1;
      }
      if (!closed) {
        return undefined;
      }
      tokens.push('""');
      continue;
    }
    if (ch === '"') {
      i += 1;
      let closed = false;
      while (i < query.length) {
        const cur = query[i] ?? "";
        if (cur === "\r" || cur === "\n") {
          return undefined;
        }
        if (cur === "\\") {
          i += 2;
          continue;
        }
        if (cur === '"') {
          i += 1;
          closed = true;
          break;
        }
        i += 1;
      }
      if (!closed) {
        return undefined;
      }
      tokens.push('""');
      continue;
    }
    if (query.startsWith("...", i)) {
      tokens.push("...");
      i += 3;
      continue;
    }
    if (GRAPHQL_PUNCTUATORS.has(ch)) {
      tokens.push(ch);
      i += 1;
      continue;
    }
    if ((ch >= "A" && ch <= "Z") || (ch >= "a" && ch <= "z") || ch === "_") {
      const start = i;
      i += 1;
      while (i < query.length) {
        const c = query[i] ?? "";
        if (
          (c >= "A" && c <= "Z") ||
          (c >= "a" && c <= "z") ||
          (c >= "0" && c <= "9") ||
          c === "_"
        ) {
          i += 1;
        } else {
          break;
        }
      }
      tokens.push(query.slice(start, i));
      continue;
    }
    if ((ch >= "0" && ch <= "9") || ch === "-") {
      const start = i;
      i += 1;
      while (i < query.length) {
        const c = query[i] ?? "";
        if (
          (c >= "0" && c <= "9") ||
          c === "." ||
          c === "e" ||
          c === "E" ||
          c === "+" ||
          c === "-"
        ) {
          i += 1;
        } else {
          break;
        }
      }
      tokens.push(query.slice(start, i));
      continue;
    }
    return undefined;
  }
  return tokens;
}

function skipBalanced(
  tokens: ReadonlyArray<string>,
  start: number,
  open: string,
  close: string,
): number | undefined {
  if (tokens[start] !== open) {
    return undefined;
  }
  let depth = 1;
  let i = start + 1;
  while (i < tokens.length && depth > 0) {
    if (tokens[i] === open) {
      depth += 1;
    } else if (tokens[i] === close) {
      depth -= 1;
    }
    i += 1;
  }
  return depth === 0 ? i : undefined;
}

function skipDirectives(tokens: ReadonlyArray<string>, start: number): number | undefined {
  let i = start;
  while (tokens[i] === "@") {
    const name = tokens[i + 1];
    if (name === undefined || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) {
      return undefined;
    }
    i += 2;
    if (tokens[i] === "(") {
      const next = skipBalanced(tokens, i, "(", ")");
      if (next === undefined) {
        return undefined;
      }
      i = next;
    }
  }
  return i;
}

/**
 * Parses top-level GraphQL operations and extracts every root selection field of any `mutation`.
 * Fails closed (`undefined`) on invalid syntax, subscriptions, or fragment spreads inside a mutation root.
 */
function inspectGraphQLMutations(
  tokens: ReadonlyArray<string>,
): { hasMutation: boolean; mutationFields: Array<string> } | undefined {
  let i = 0;
  let hasMutation = false;
  const mutationFields: Array<string> = [];
  if (tokens.length === 0) {
    return undefined;
  }
  while (i < tokens.length) {
    const head = tokens[i];
    if (head === "{") {
      const next = skipBalanced(tokens, i, "{", "}");
      if (next === undefined) {
        return undefined;
      }
      i = next;
      continue;
    }
    if (head === "fragment") {
      i += 1;
      while (i < tokens.length && tokens[i] !== "{") {
        if (tokens[i] === "(") {
          const next = skipBalanced(tokens, i, "(", ")");
          if (next === undefined) {
            return undefined;
          }
          i = next;
        } else {
          i += 1;
        }
      }
      const next = skipBalanced(tokens, i, "{", "}");
      if (next === undefined) {
        return undefined;
      }
      i = next;
      continue;
    }
    if (head === "query") {
      i += 1;
      while (i < tokens.length && tokens[i] !== "{") {
        if (tokens[i] === "(") {
          const next = skipBalanced(tokens, i, "(", ")");
          if (next === undefined) {
            return undefined;
          }
          i = next;
        } else {
          i += 1;
        }
      }
      const next = skipBalanced(tokens, i, "{", "}");
      if (next === undefined) {
        return undefined;
      }
      i = next;
      continue;
    }
    if (head === "mutation") {
      hasMutation = true;
      i += 1;
      if (tokens[i] !== undefined && /^[A-Za-z_][A-Za-z0-9_]*$/.test(tokens[i] ?? "")) {
        i += 1;
      }
      if (tokens[i] === "(") {
        const next = skipBalanced(tokens, i, "(", ")");
        if (next === undefined) {
          return undefined;
        }
        i = next;
      }
      const afterDir = skipDirectives(tokens, i);
      if (afterDir === undefined || tokens[afterDir] !== "{") {
        return undefined;
      }
      i = afterDir + 1;
      while (i < tokens.length && tokens[i] !== "}") {
        if (tokens[i] === "...") {
          return undefined;
        }
        let field = tokens[i];
        if (field === undefined || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(field)) {
          return undefined;
        }
        i += 1;
        if (tokens[i] === ":") {
          field = tokens[i + 1];
          if (field === undefined || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(field)) {
            return undefined;
          }
          i += 2;
        }
        mutationFields.push(field);
        if (tokens[i] === "(") {
          const next = skipBalanced(tokens, i, "(", ")");
          if (next === undefined) {
            return undefined;
          }
          i = next;
        }
        const afterFieldDir = skipDirectives(tokens, i);
        if (afterFieldDir === undefined) {
          return undefined;
        }
        i = afterFieldDir;
        if (tokens[i] === "{") {
          const next = skipBalanced(tokens, i, "{", "}");
          if (next === undefined) {
            return undefined;
          }
          i = next;
        }
      }
      if (tokens[i] !== "}") {
        return undefined;
      }
      i += 1;
      continue;
    }
    return undefined;
  }
  return { hasMutation, mutationFields };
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
 * Uses a single-pass GraphQL lexer and a mutation root-field allowlist so comment/block-string differentials,
 * aliases, fragment spreads, and opaque node-ID git/admin mutations fail closed while read queries and
 * PR/issue collaboration mutations on other repos continue to work.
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
  const tokens = tokenizeGraphQL(query);
  if (tokens === undefined) {
    return true;
  }
  const inspected = inspectGraphQLMutations(tokens);
  if (inspected === undefined) {
    return true;
  }
  if (!inspected.hasMutation) {
    return false;
  }
  if (
    inspected.mutationFields.length === 0 ||
    inspected.mutationFields.some((field) => !ALLOWED_GITHUB_GRAPHQL_MUTATIONS.has(field))
  ) {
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
  const segments = decodePathSegments(path);
  if (normalizedHost === "github.com") {
    const isReceivePackQuery = new URLSearchParams(search)
      .getAll("service")
      .some((value) => value.toLowerCase() === "git-receive-pack");
    const isNonRead = upper !== "GET" && upper !== "HEAD";
    if (segments === undefined || segments.length < 3) {
      return isNonRead || isReceivePackQuery;
    }
    const [owner, rawRepo, ...restParts] = segments;
    if (owner === undefined || rawRepo === undefined) {
      return isNonRead || isReceivePackQuery;
    }
    const repoName = rawRepo.endsWith(".git") ? rawRepo.slice(0, -4) : rawRepo;
    if (repoName === "") {
      return isNonRead || isReceivePackQuery;
    }
    if (`${owner}/${repoName}` !== target) {
      return false;
    }
    const rest = `/${restParts.join("/")}`;
    if (rest === "/git-receive-pack") {
      return true;
    }
    if (rest === "/info/refs") {
      return isReceivePackQuery;
    }
    if (rest === "/git-upload-pack") {
      return false;
    }
    return isNonRead || isReceivePackQuery;
  }
  if (normalizedHost === "api.github.com") {
    if (upper === "GET" || upper === "HEAD") {
      return false;
    }
    if (segments === undefined) {
      return true;
    }
    if (segments[0] === "repositories") {
      return true;
    }
    return (
      segments[0] === "repos" && segments.length >= 3 && `${segments[1]}/${segments[2]}` === target
    );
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
