/** A project's secrets and how each reaches its agents. Pure, so tests can use it. */
import { matchDomainPattern, normalizeAllowedDomains } from "./egress-policy";
import { isUnambiguous, isUnderPrefix } from "./job-spec";
import { formatError, isJsonObject } from "./parse";
import { parseRepo } from "./project";
import { cardLabel, checkTypedText, parseCard } from "./typed-secrets";
import type { TypedSecret } from "./typed-secrets";

/** The header a proxy secret is sent in: a line with `{secret}` for the value, or Basic authentication. */
export type SecretHeader = { header: string } | { basicUser: string };

/**
 * `proxy`: added to matching requests outside the sandbox, so an agent can use it but not read it.
 * `env`: a real value in the sandbox's environment, which an agent can read and leak.
 * `typed`: typed into a page in the sandbox's Chrome (when the owner approves if `approve` is set), and kept from what the agent reads.
 */
export type SecretUse =
  | ({
      kind: "proxy";
      /** `api.example.com` or `*.example.com`, each with a path if only requests under it get the secret. */
      hosts: Array<string>;
    } & SecretHeader)
  | { kind: "env" }
  | { kind: "typed"; form: "text"; approve?: boolean }
  /** `card` names it without giving it away, such as "Visa ending 4242"; it is read from the value when that is set. */
  | {
      kind: "typed";
      form: "card";
      card: string;
      /** Which of its owner's addresses it is billed to (`Details`), when not to the default one. */
      billing?: string;
      approve?: boolean;
    };

/** A secret without its value (`GET /secrets`). */
export type SecretSummary = {
  name: string;
  /** The repositories whose agents get it; without any, all agents do. */
  repos?: Array<string>;
  use: SecretUse;
  updatedAt: number;
};

export type SecretChange = {
  createOnly?: true;
  name: string;
  /** Where it is set. A secret that one of these has already is changed for all that share it. Without any, for every agent. */
  repos?: Array<string>;
  /** Who gets it from now on, `null` for every agent. Left out, whoever had it and `repos`. */
  moveTo?: Array<string> | null;
  /** Left out, the secret keeps its value. */
  value?: string;
  /** Left out, the secret keeps its use. */
  use?: SecretUse;
};

type SecretSetting = { use: SecretUse; value: string };

export type RequestHeader = { name: string; value: string; secret: string };

export const SECRET_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

const BLOCKED_ENV_EXACT = new Set([
  "PATH",
  "HOME",
  "SHELL",
  "IFS",
  "ENV",
  "BASH_ENV",
  "CDPATH",
  "PROMPT_COMMAND",
  "ZDOTDIR",
  "TMPDIR",
  "TEMP",
  "TMP",
  "NODE_OPTIONS",
  "NODE_PATH",
  "NODE_EXTRA_CA_CERTS",
  "PYTHONSTARTUP",
  "PYTHONPATH",
  "PYTHONHOME",
  "PYTHONUSERBASE",
  "CLOUDFLARE_API_TOKEN",
  "E2B_API_KEY",
  "SAIL_API_KEY",
  "SSL_CERT_FILE",
  "SSL_CERT_DIR",
  "CURL_HOME",
  "HTTP_PROXY",
  "HTTPS_PROXY",
  "ALL_PROXY",
  "NO_PROXY",
  "PERL5OPT",
  "PERL5LIB",
  "RUBYOPT",
  "RUBYLIB",
  "EDITOR",
  "VISUAL",
  "PAGER",
  "BROWSER",
  "JAVA_TOOL_OPTIONS",
  "JDK_JAVA_OPTIONS",
  "_JAVA_OPTIONS",
  "LESSOPEN",
  "PS0",
  "PS1",
  "PS2",
  "PS4",
  "XDG_CONFIG_HOME",
  "XDG_DATA_HOME",
  "MAKEFLAGS",
  "GNUMAKEFLAGS",
  "MAKEFILES",
  "TAR_OPTIONS",
  "RIPGREP_CONFIG_PATH",
  "GH_TOKEN",
  "GH_HOST",
  "GH_CONFIG_DIR",
  "PIP_INDEX_URL",
  "PIP_EXTRA_INDEX_URL",
  "PIP_CONFIG_FILE",
  "UV_INDEX_URL",
  "UV_CONFIG_FILE",
  "SSH_ASKPASS",
  "SSH_ASKPASS_REQUIRE",
  "SUDO_ASKPASS",
  "BUN_OPTIONS",
  "GOFLAGS",
  "RUSTC",
  "RUSTC_WRAPPER",
  "RUSTC_WORKSPACE_WRAPPER",
  "RUSTFLAGS",
  "CC",
  "CXX",
  "OPENSSL_CONF",
  "GCONV_PATH",
  "GLIBC_TUNABLES",
  "SHELLOPTS",
  "BASHOPTS",
  "BASH_VERSINFO",
  "PYTHONINSPECT",
  "PYTHONBREAKPOINT",
  "REQUESTS_CA_BUNDLE",
  "CURL_CA_BUNDLE",
  "NODE_TLS_REJECT_UNAUTHORIZED",
  "WGETRC",
  "DOCKER_HOST",
  "HISTFILE",
  "VIMINIT",
  "MANPAGER",
  "LUA_INIT",
  "PERL5DB",
  "EXECIGNORE",
  "UID",
  "EUID",
  "PPID",
  "BASHPID",
]);

const BLOCKED_ENV_PREFIXES = ["LD_", "DYLD_", "GIT_", "BRIDGE_", "BASH_FUNC_", "NPM_CONFIG_"];

const BLOCKED_KEEP_EXTRA_EXACT = new Set(["GITHUB_TOKEN"]);

const BLOCKED_KEEP_EXTRA_PREFIXES = [
  "PIP_",
  "UV_",
  "GH_",
  "CARGO_",
  "BUN_",
  "SSH_",
  "YARN_",
  "COREPACK_",
];

// agent-rule (not a user rule): 2026-12-30 — block runtime-hijacking env variable names in exported secrets.
/** Whether `name` alters runtime/shell/proxy execution and must not be stored as an exported secret. */
export function isBlockedEnvSecretName(name: string): boolean {
  const upper = name.toUpperCase();
  return (
    BLOCKED_ENV_EXACT.has(upper) || BLOCKED_ENV_PREFIXES.some((prefix) => upper.startsWith(prefix))
  );
}

/** Stricter check for agent-initiated `keep_secret`, also blocking broad tool/CLI prefixes that owners may still store manually. */
export function isBlockedKeepSecretName(name: string): boolean {
  if (isBlockedEnvSecretName(name)) {
    return true;
  }
  const upper = name.toUpperCase();
  return (
    BLOCKED_KEEP_EXTRA_EXACT.has(upper) ||
    BLOCKED_KEEP_EXTRA_PREFIXES.some((prefix) => upper.startsWith(prefix))
  );
}
const SLOT = "{secret}";
const BEARER = `Authorization: Bearer ${SLOT}`;

/** What a proxy secret's environment variable holds, for tools that insist on a key. */
export const PLACEHOLDER = "added-by-egress";

type Place = { host: string; pathPrefix: string };

function placeOf(address: string): Place {
  const slash = address.indexOf("/");
  return slash === -1
    ? { host: address, pathPrefix: "/" }
    : { host: address.slice(0, slash), pathPrefix: address.slice(slash) };
}

function parseHost(text: string): string {
  const place = placeOf(text.trim().replace(/^https:\/\//i, ""));
  const [host] = normalizeAllowedDomains([place.host]);
  if (host === undefined || host === "*") {
    throw new Error("name the hosts a proxy secret is for; any host it is sent to can read it");
  }
  // Before the URL parser resolves dots, which could widen the path that was asked for.
  if (/[?#*]/.test(place.pathPrefix) || !isUnambiguous(place.pathPrefix)) {
    throw new Error(`${place.pathPrefix} is no plain path, such as /v1/customers`);
  }
  const path = new URL(`https://${host}${place.pathPrefix}`).pathname.replace(/\/*$/, "/");
  return path === "/" ? host : `${host}${path}`;
}

function parseHeader(value: { header?: unknown; basicUser?: unknown }): SecretHeader {
  if (value.header !== undefined && value.basicUser !== undefined) {
    throw new Error("give header or basicUser, not both");
  }
  if (typeof value.basicUser === "string") {
    return { basicUser: value.basicUser };
  }
  const header = value.header ?? BEARER;
  if (typeof header !== "string") {
    throw new TypeError("header must be a string");
  }
  const line = header.includes(":") ? header : `${header}: ${SLOT}`;
  if (!line.includes(SLOT)) {
    throw new Error(`header needs ${SLOT} where the value goes, such as "${BEARER}"`);
  }
  return { header: line };
}

function parseApprove(value: unknown): boolean | undefined {
  if (value === undefined) {
    return undefined;
  }
  if (typeof value !== "boolean") {
    throw new Error("approve must be true or false");
  }
  return value;
}

/** Reads a use, from a request or as stored. Throws an Error saying what is wrong. */
export function parseSecretUse(value: unknown): SecretUse {
  if (!isJsonObject(value)) {
    throw new Error("use is an object");
  }
  if (value["kind"] === "env") {
    return { kind: "env" };
  }
  if (value["kind"] === "typed" && value["form"] === "text") {
    const approve = parseApprove(value["approve"]);
    return { kind: "typed", form: "text", ...(approve !== undefined && { approve }) };
  }
  if (value["kind"] === "typed" && value["form"] === "card") {
    const { card, billing, address } = value;
    if (address !== undefined) {
      throw new Error("a card's address is now under Your details; load this page again");
    }
    const approve = parseApprove(value["approve"]);
    return {
      kind: "typed",
      form: "card",
      card: typeof card === "string" ? card : "",
      ...(typeof billing === "string" && { billing }),
      ...(approve !== undefined && { approve }),
    };
  }
  const hosts = value["hosts"];
  if (
    value["kind"] !== "proxy" ||
    !Array.isArray(hosts) ||
    hosts.length === 0 ||
    !hosts.every((host) => typeof host === "string")
  ) {
    throw new Error(
      'use is { "kind": "proxy", "hosts": [...] }, { "kind": "env" } or { "kind": "typed", "form": "card" or "text" }',
    );
  }
  return { kind: "proxy", hosts: hosts.map(parseHost), ...parseHeader(value) };
}

/** Whether agents use a secret the same way, whatever its owner chose about it, such as to be asked first. */
export function isSameUse(one: SecretUse, other: SecretUse): boolean {
  const how = (use: SecretUse) =>
    use.kind === "proxy"
      ? JSON.stringify([
          use.hosts.toSorted((a, b) => a.localeCompare(b)),
          "header" in use ? ["header", use.header] : ["user", use.basicUser],
        ])
      : use.kind === "typed"
        ? use.form
        : use.kind;
  return how(one) === how(other);
}

/** For `?repo=`: the secrets an agent without a repository gets. */
export const NO_REPO = "none";

export function isSameRepo(a: string, b: string): boolean {
  return a.toLowerCase() === b.toLowerCase();
}

/** Each once, as GitHub's names ignore case. */
export function uniqueRepos(repos: ReadonlyArray<string>): Array<string> {
  return repos.filter((repo, i) => repos.findIndex((one) => isSameRepo(one, repo)) === i);
}

/**
 * Reads every `repo` of a request about secrets, which leaves it out for the ones every agent gets. Throws an Error for
 * anything but repositories, as a slip must not make a project's secret everyone's.
 */
export function parseSecretRepos(given: ReadonlyArray<string>): Array<string> | undefined {
  if (given.length === 0) {
    return undefined;
  }
  return uniqueRepos(
    given.map((text) => {
      const ref = parseRepo(text);
      if (ref === undefined || ref.branch !== undefined) {
        throw new Error("repo must be a GitHub repository, as owner/name");
      }
      return ref.repo;
    }),
  );
}

function parseMoveTo(value: unknown): Array<string> | null {
  if (value === null) {
    return null;
  }
  const repos =
    Array.isArray(value) && value.every((one) => typeof one === "string")
      ? parseSecretRepos(value)
      : undefined;
  if (repos === undefined) {
    throw new Error("moveTo lists repositories, as owner/name, or is null for every agent");
  }
  return repos;
}

/** Reads `PUT /secrets/:name`. Throws an Error saying what is wrong. */
export function parseSecretChange(
  name: string,
  repos: Array<string> | undefined,
  body: unknown,
): SecretChange {
  if (!SECRET_NAME.test(name)) {
    throw new Error("a secret is named like an environment variable: letters, digits and _");
  }
  if (!isJsonObject(body)) {
    throw new Error("expected a JSON object");
  }
  const { value, use, createOnly, moveTo, ...others } = body;
  const [other] = Object.keys(others);
  if (other !== undefined) {
    throw new Error(`${other} is not part of a secret; its repositories go in ?repo=owner/name`);
  }
  const change: SecretChange = { name };
  if (createOnly !== undefined) {
    if (createOnly !== true) {
      throw new Error("createOnly must be true");
    }
    change.createOnly = true;
  }
  if (repos !== undefined) {
    change.repos = repos;
  }
  if (moveTo !== undefined) {
    change.moveTo = parseMoveTo(moveTo);
  }
  if (value !== undefined) {
    if (typeof value !== "string" || value === "" || value.includes("\0")) {
      throw new Error("value must be text");
    }
    change.value = value;
  }
  if (use !== undefined) {
    change.use = parseSecretUse(use);
  }
  return change;
}

function base64(text: string): string {
  return btoa(String.fromCodePoint(...new TextEncoder().encode(text)));
}

function headerOf(name: string, header: SecretHeader, value: string): RequestHeader {
  if ("basicUser" in header) {
    const login = base64(`${header.basicUser}:${value}`);
    return { name: "authorization", value: `Basic ${login}`, secret: name };
  }
  const colon = header.header.indexOf(":");
  return {
    name: header.header.slice(0, colon).trim().toLowerCase(),
    value: header.header
      .slice(colon + 1)
      .trim()
      .replaceAll(SLOT, () => value),
    secret: name,
  };
}

/** `use` and `value` as they are stored. Throws unless the value can be used that way. */
function checkedSecret(name: string, use: SecretUse, value: string): SecretSetting {
  if (use.kind !== "typed" && isBlockedEnvSecretName(name)) {
    throw new Error("reserved runtime variable and cannot be stored as an exported secret");
  }
  if (use.kind === "typed") {
    const { approve, ...rest } = use;
    const normalized = approve === true ? { ...rest, approve: true } : rest;
    if (normalized.form === "card") {
      const card = parseCard(value);
      return { use: { ...normalized, card: cardLabel(card) }, value: JSON.stringify(card) };
    }
    checkTypedText(value);
    return { use: normalized, value };
  }
  if (use.kind === "proxy") {
    const header = headerOf(name, use, value);
    try {
      new Headers().set(header.name, header.value);
    } catch {
      throw new Error("this value or header can't be sent as an HTTP header");
    }
  }
  return { use, value };
}

function isAt({ host, pathPrefix }: Place, url: { host: string; path: string }): boolean {
  return matchDomainPattern(url.host, host) && isUnderPrefix(url.path, pathPrefix);
}

/** The headers a request gets. Of two secrets in the same header, the one set for a closer address counts. */
export function secretHeaders(
  secrets: ReadonlyArray<SecretSummary & { value: string }>,
  url: { host: string; path: string },
): Array<RequestHeader> {
  const found = secrets.flatMap(({ name, repos, use, value }) =>
    use.kind !== "proxy"
      ? []
      : use.hosts
          .map(placeOf)
          .filter((place) => isAt(place, url))
          .map(({ host, pathPrefix }) => ({
            header: headerOf(name, use, value),
            fit: [host.startsWith("*.") ? 0 : 1, pathPrefix.length, repos === undefined ? 0 : 1],
          })),
  );
  const closestLast = found.toSorted(
    (a, b) => a.fit.map((part, i) => part - (b.fit[i] ?? 0)).find((by) => by !== 0) ?? 0,
  );
  return [...new Map(closestLast.map(({ header }) => [header.name, header])).values()];
}

/** The hosts whose requests get a secret. */
export function secretHosts(secrets: ReadonlyArray<SecretSummary>): Array<string> {
  return [
    ...new Set(
      secrets.flatMap(({ use }) =>
        use.kind === "proxy" ? use.hosts.map((address) => placeOf(address).host) : [],
      ),
    ),
  ];
}

/** What bash reads to have the secrets in its environment. */
export function secretExports(
  secrets: ReadonlyArray<{ name: string; use: SecretUse; value: string }>,
): string {
  return secrets
    .flatMap(({ name, use, value }) => {
      if (use.kind === "typed") {
        return [];
      }
      const shown = use.kind === "env" ? value : PLACEHOLDER;
      return [`export ${name}='${shown.replaceAll("'", String.raw`'\''`)}'\n`];
    })
    .join("");
}

/** How a secret is used, in words. */
export function describeUse(use: SecretUse): string {
  if (use.kind === "env") {
    return "environment variable, readable by agents";
  }
  if (use.kind === "typed") {
    const when = use.approve ? " when you approve" : "";
    return use.form === "card"
      ? `${use.card}, typed into payment forms${when}; agents cannot read it`
      : `typed into web pages${when}; agents cannot read it`;
  }
  const header = "basicUser" in use ? `Authorization: Basic ${use.basicUser}:${SLOT}` : use.header;
  return `added to HTTPS requests to ${use.hosts.join(", ")} as "${header}"`;
}

/** What an agent in a sandbox is told. */
export function secretsText(
  secrets: ReadonlyArray<SecretSummary>,
  repo: string | undefined,
): string {
  const proxied = secrets.filter(({ use }) => use.kind === "proxy");
  const plain = secrets.filter(({ use }) => use.kind === "env");
  const typed = secrets.filter(({ use }) => use.kind === "typed");
  const list = (some: typeof secrets) =>
    some.map(({ name, use }) =>
      use.kind === "env"
        ? `- $${name}`
        : use.kind === "typed"
          ? `- ${name}: ${use.form === "card" ? `a payment card, ${use.card}` : "one line of text"}${use.approve ? " (asks your owner first)" : ""}`
          : `- ${name}: ${describeUse(use)}`,
    );
  const where = repo === undefined ? "" : ` --repo ${repo}`;
  return [
    ...(secrets.length === 0 ? ["Your owner has set no secrets for your work here."] : []),
    ...(proxied.length === 0
      ? []
      : [
          `Secrets you can use but not read. The platform adds each outside your sandbox, so make the request from bash or a program, without a key; a variable of the same name holds a placeholder for tools that insist on one. Requests by pages in Chrome don't get them.`,
          ...list(proxied),
        ]),
    ...(plain.length === 0
      ? []
      : [
          `Secrets in your environment. These are the real values: what you print, commit or send shows them.`,
          ...list(plain),
        ]),
    ...(typed.length === 0
      ? []
      : [
          `Details the platform types into a web page for you, which you cannot read. Open the page in Chrome, then call type_secret.`,
          ...list(typed),
        ]),
    `When the task needs a credential you don't have, ask for it with ask_owner and its \`secret\`: your owner gets a form here with all but the value filled in. They can also set it under Secrets in the page's Settings, or on their computer with \`cloud-agents secrets set NAME --host api.example.com${where}\`. You have it from your next step on.`,
  ].join("\n");
}

/** A typed secret set again without saying whether it asks for approval (or where a card is billed to) keeps what it had. */
function withTyped(
  use: SecretUse | undefined,
  before: SecretUse | undefined,
): SecretUse | undefined {
  if (use?.kind !== "typed") {
    return use;
  }
  if (before?.kind === "typed") {
    if (use.form === "card" && before.form === "card") {
      return { ...before, ...use };
    }
    if (use.form === "text" && before.form === "text") {
      return { ...before, ...use };
    }
  }
  // agent-rule (not a user rule): 2026-12-30 — Thomas chose to default new payment cards to ask-first (matching SECURITY.md).
  if (use.form === "card" && use.approve === undefined) {
    return { ...use, approve: true };
  }
  return use;
}

/** Throws what to tell whoever asked. */
export function changedSecret(
  change: SecretChange,
  existing: SecretSetting | undefined,
): SecretSetting {
  const use = withTyped(change.use, existing?.use) ?? existing?.use;
  const value = change.value ?? existing?.value;
  if (use === undefined) {
    throw new Error(
      `${change.name} is new: say how agents use it, with --host, --env, --card or --typed`,
    );
  }
  if (value === undefined) {
    throw new Error(`${change.name} is new and needs a value`);
  }
  if (existing !== undefined && change.value === undefined) {
    if (
      use.kind !== existing.use.kind ||
      (use.kind === "typed" && existing.use.kind === "typed" && use.form !== existing.use.form)
    ) {
      throw new Error(`${change.name}: re-enter the value to change how this secret is used`);
    }
    if (use.kind === "proxy" && existing.use.kind === "proxy") {
      const existingHosts = new Set(existing.use.hosts);
      if (use.hosts.some((host) => !existingHosts.has(host))) {
        throw new Error(`${change.name}: re-enter the value to send this secret to a new host`);
      }
    }
  }
  try {
    return checkedSecret(change.name, use, value);
  } catch (error) {
    throw new Error(`${change.name}: ${formatError(error)}`, { cause: error });
  }
}

/** The secrets that are typed into pages, with their values. */
export function typedSecrets(
  secrets: ReadonlyArray<{ name: string; use: SecretUse; value: string }>,
): Array<TypedSecret> {
  return secrets.flatMap(({ name, use, value }) =>
    use.kind === "typed" ? [{ name, form: use.form, value }] : [],
  );
}
