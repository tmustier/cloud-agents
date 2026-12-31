import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import {
  closeSync,
  constants as fsConstants,
  existsSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { parseEnv } from "node:util";
import { builtinProviders } from "@earendil-works/pi-ai/providers/all";
import type { JsonObject } from "@earendil-works/pi-durable";
import { normalizeAccessTeamDomain } from "../src/access.ts";
import { normalizeOwnerId } from "../src/auth.ts";
import { formatError, isJsonObject } from "../src/parse.ts";

export type ExecResult = {
  status: number;
  stdout: string;
  stderr: string;
};

export type OnboardDeps = {
  cwd?: string;
  configDir?: string;
  env?: NodeJS.ProcessEnv;
  nodeVersion?: string;
  arch?: string;
  platform?: NodeJS.Platform;
  fetch?: typeof globalThis.fetch;
  exec?: (
    file: string,
    args: ReadonlyArray<string>,
    options?: { cwd?: string; env?: NodeJS.ProcessEnv },
  ) => ExecResult;
  runDeploy?: (
    args: ReadonlyArray<string>,
    options: { cwd: string; env: NodeJS.ProcessEnv },
  ) => number;
  randomBytes?: (size: number) => Uint8Array;
  stdout?: (line: string) => void;
  stderr?: (line: string) => void;
};

export type DoctorIssue = {
  code: string;
  severity: "error" | "warning" | "info";
  message: string;
  fix?: string;
  url?: string;
};

export type CloudflareAccountSummary = {
  id: string;
  name: string;
};

export type DoctorReport = {
  ok: boolean;
  checks: {
    node: { current: string; required: string; ok: boolean };
    nodeModules: { present: boolean; ok: boolean };
    docker: {
      available: boolean;
      linuxAmd64: boolean;
      containerdSnapshotter: boolean;
      architecture?: string;
      driver?: string;
      ok: boolean;
    };
    wrangler: {
      authenticated: boolean;
      authSource: "env" | "wrangler" | "none";
      accounts: Array<CloudflareAccountSummary>;
      ambientTokenOverride: boolean;
      ok: boolean;
    };
    cloudflare?: {
      accountId: string;
      workersDevSubdomain?: string;
      r2Enabled?: boolean;
      containersReady?: boolean;
      ok: boolean;
    };
    envFile: {
      present: boolean;
      accountId?: string;
      owner?: string;
      ownerValid?: boolean;
      accessTeamDomainNeedsNormalization?: boolean;
      partialAccessVars?: Array<string>;
      secretsLocalPresent: boolean;
      ok: boolean;
    };
    cliConfig: {
      path: string;
      present: boolean;
      url?: string;
      hasToken: boolean;
      mode?: string;
      ok: boolean;
    };
    deployment?: {
      url: string;
      reachable: boolean;
      owner?: string;
      role?: string;
      revision?: string;
      modelCount?: number;
      providers?: Array<string>;
    };
  };
  issues: Array<DoctorIssue>;
};

const DEFAULT_REQUIRED_NODE = "26.15.1";
const CLOUDFLARE_API = "https://api.cloudflare.com/client/v4";
const RESERVED_OWNER_NAMES = "owner, admin, control, directory, system, default";
const KEY_PROVIDER_NAME = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,99}$/;
const LOGIN_PROVIDER_NAME = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/;
const ACCOUNT_ID_PATTERN = /^[a-zA-Z0-9_-]{1,64}$/;
const SUBDOMAIN_PATTERN = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i;
const HEX_64 = /^[0-9a-f]{64}$/i;

export const PLATFORM_KEY_PROVIDERS: ReadonlySet<string> = new Set([
  "github",
  "github-billing",
  "e2b",
  "sailbox",
  "slack-bot",
  "slack-signing-secret",
  "cloudflare-analytics",
  "cloudflare-observability",
  "cloudflare-alerts",
  "cloudflare-deploy",
]);

const PROVIDER_ALIASES: ReadonlyMap<string, string> = new Map([
  ["claude", "anthropic"],
  ["chatgpt", "openai-codex"],
  ["codex", "openai-codex"],
  ["gemini", "google"],
  ["grok", "xai"],
  ["bedrock", "amazon-bedrock"],
  ["vertex", "google-vertex"],
]);

/** Validates an owner handle against the strict lowercase `src/auth.ts` rules. */
export function validateOwnerHandle(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed === "" || trimmed !== raw) {
    throw new Error(
      `Invalid owner "${raw}": must be 1-32 lowercase characters matching [a-z0-9][a-z0-9._-]* (not ${RESERVED_OWNER_NAMES}).`,
    );
  }
  let normalized: string;
  try {
    normalized = normalizeOwnerId(raw);
  } catch {
    throw new Error(
      `Invalid owner "${raw}": must be 1-32 lowercase characters matching [a-z0-9][a-z0-9._-]* and cannot be a reserved name (${RESERVED_OWNER_NAMES}).`,
    );
  }
  if (normalized !== raw) {
    throw new Error(`Invalid owner "${raw}": must be lowercase (use "${normalized}").`);
  }
  return normalized;
}

/** Validates a provider id for `cloud-agents creds key`. */
export function validateKeyProvider(provider: string, options?: { custom?: boolean }): string {
  if (!KEY_PROVIDER_NAME.test(provider)) {
    throw new Error(
      `Invalid provider "${provider}": use letters, digits, dots, underscores and hyphens.`,
    );
  }
  if (options?.custom === true || PLATFORM_KEY_PROVIDERS.has(provider)) {
    return provider;
  }
  const providers = builtinProviders().filter((entry) => entry.getModels().length > 0);
  const matched = providers.find((entry) => entry.id === provider);
  if (matched !== undefined) {
    if (matched.auth.apiKey === undefined && matched.auth.oauth !== undefined) {
      throw new Error(
        `Provider "${provider}" uses OAuth sign-in, not an API key. Run \`cloud-agents login ${provider}\` (or pass --custom).`,
      );
    }
    return provider;
  }
  if (provider === "antigravity") {
    throw new Error(
      'Provider "antigravity" uses OAuth sign-in, not an API key. Run `cloud-agents login antigravity`.',
    );
  }
  const alias = PROVIDER_ALIASES.get(provider.toLowerCase());
  if (alias !== undefined) {
    throw new Error(
      `Unknown provider "${provider}". Did you mean "${alias}"? Pass --custom to store a custom key.`,
    );
  }
  throw new Error(
    `Unknown provider "${provider}". Check supported providers with \`cloud-agents models\` or pass --custom to store a custom provider or platform key.`,
  );
}

/** Validates a provider id for `cloud-agents login`. */
export function validateLoginProvider(provider: string): string {
  if (!LOGIN_PROVIDER_NAME.test(provider)) {
    throw new Error(
      `Invalid login provider "${provider}": use letters, digits, dots, underscores and hyphens.`,
    );
  }
  const supported = [
    ...builtinProviders()
      .filter((entry) => entry.getModels().length > 0 && entry.auth.oauth !== undefined)
      .map((entry) => entry.id),
    "antigravity",
  ];
  if (supported.includes(provider)) {
    return provider;
  }
  const alias = PROVIDER_ALIASES.get(provider.toLowerCase());
  if (alias !== undefined && supported.includes(alias)) {
    throw new Error(
      `Unknown login provider "${provider}". Did you mean "${alias}"? Supported: ${supported.join(", ")}.`,
    );
  }
  throw new Error(
    `Unknown login provider "${provider}". Supported login providers: ${supported.join(", ")}.`,
  );
}

function defaultExec(
  file: string,
  args: ReadonlyArray<string>,
  options?: { cwd?: string; env?: NodeJS.ProcessEnv },
): ExecResult {
  const result = spawnSync(file, [...args], {
    cwd: options?.cwd,
    env: options?.env,
    encoding: "utf8",
  });
  if (result.error !== undefined) {
    return { status: 127, stdout: result.stdout ?? "", stderr: result.error.message };
  }
  return {
    status: result.status ?? 1,
    stdout: result.stdout ?? "",
    stderr: result.stderr ?? "",
  };
}

function defaultRunDeploy(
  args: ReadonlyArray<string>,
  options: { cwd: string; env: NodeJS.ProcessEnv },
): number {
  const result = spawnSync("bash", ["scripts/deploy.sh", ...args], {
    cwd: options.cwd,
    env: options.env,
    stdio: "inherit",
  });
  if (result.error !== undefined) {
    throw result.error;
  }
  return result.status ?? 1;
}

function resolvedDeps(deps?: OnboardDeps) {
  const env = deps?.env ?? process.env;
  return {
    cwd: deps?.cwd ?? process.cwd(),
    configDir:
      deps?.configDir ??
      env["CLOUD_AGENTS_CONFIG_DIR"] ??
      join(homedir(), ".config", "cloud-agents"),
    env,
    nodeVersion: deps?.nodeVersion ?? process.versions.node,
    arch: deps?.arch ?? process.arch,
    platform: deps?.platform ?? process.platform,
    fetch: deps?.fetch ?? globalThis.fetch,
    exec: deps?.exec ?? defaultExec,
    runDeploy: deps?.runDeploy ?? defaultRunDeploy,
    randomBytes: deps?.randomBytes ?? ((size: number) => randomBytes(size)),
    stdout: deps?.stdout ?? ((line: string) => console.log(line)),
    stderr: deps?.stderr ?? ((line: string) => console.error(line)),
  };
}

function parseVersion(version: string): [number, number, number] | undefined {
  const match = /^v?(\d+)\.(\d+)\.(\d+)/.exec(version.trim());
  if (match === null) {
    return undefined;
  }
  return [Number(match[1]), Number(match[2]), Number(match[3])];
}

function isVersionAtLeast(current: string, required: string): boolean {
  const a = parseVersion(current);
  const b = parseVersion(required);
  if (a === undefined || b === undefined) {
    return current.trim() === required.trim();
  }
  if (a[0] !== b[0]) {
    return a[0] > b[0];
  }
  if (a[1] !== b[1]) {
    return a[1] > b[1];
  }
  return a[2] >= b[2];
}

function readRequiredNode(cwd: string): string {
  const file = join(cwd, ".node-version");
  if (!existsSync(file)) {
    return DEFAULT_REQUIRED_NODE;
  }
  const value = readFileSync(file, "utf8").trim();
  return value === "" ? DEFAULT_REQUIRED_NODE : value;
}

function readDotEnv(filePath: string): Record<string, string | undefined> {
  if (!existsSync(filePath)) {
    return {};
  }
  return parseEnv(readFileSync(filePath, "utf8"));
}

function resolveCloudflareAuth(
  deps: ReturnType<typeof resolvedDeps>,
): { token: string; source: "env" | "wrangler" } | undefined {
  const envToken = deps.env["CLOUDFLARE_API_TOKEN"]?.trim();
  if (envToken) {
    return { token: envToken, source: "env" };
  }
  const localWrangler = join(deps.cwd, "node_modules", ".bin", "wrangler");
  const wranglerBin = existsSync(localWrangler) ? localWrangler : "wrangler";
  const result = deps.exec(wranglerBin, ["auth", "token", "--json"], {
    cwd: deps.cwd,
    env: deps.env,
  });
  if (result.status !== 0) {
    return undefined;
  }
  try {
    const parsed: unknown = JSON.parse(result.stdout);
    if (isJsonObject(parsed) && typeof parsed["token"] === "string" && parsed["token"] !== "") {
      return { token: parsed["token"], source: "wrangler" };
    }
  } catch {
    return undefined;
  }
  return undefined;
}

type CfResponse = {
  status: number;
  ok: boolean;
  result?: unknown;
  errors: Array<{ code?: number; message?: string }>;
};

async function cfGet(
  fetchImpl: typeof globalThis.fetch,
  token: string,
  path: string,
): Promise<CfResponse> {
  const response = await fetchImpl(`${CLOUDFLARE_API}${path}`, {
    headers: { authorization: `Bearer ${token}` },
    signal: AbortSignal.timeout(15_000),
  });
  let body: unknown;
  try {
    body = await response.json();
  } catch {
    body = undefined;
  }
  const errors =
    isJsonObject(body) && Array.isArray(body["errors"])
      ? body["errors"].filter(isJsonObject).map((entry) => ({
          code: typeof entry["code"] === "number" ? entry["code"] : undefined,
          message: typeof entry["message"] === "string" ? entry["message"] : undefined,
        }))
      : [];
  const result = isJsonObject(body) ? body["result"] : undefined;
  return { status: response.status, ok: response.ok, result, errors };
}

function checkDocker(
  deps: ReturnType<typeof resolvedDeps>,
  issues: Array<DoctorIssue>,
): DoctorReport["checks"]["docker"] {
  const info = deps.exec("docker", ["info", "--format", "{{json .}}"], {
    cwd: deps.cwd,
    env: deps.env,
  });
  if (info.status !== 0) {
    issues.push({
      code: "docker_unavailable",
      severity: "error",
      message:
        "Docker daemon is not running or not installed (required for first container deploy; not needed for `npm run dev:offline`).",
      fix: "Start Docker Desktop, OrbStack, or Colima before deploying.",
    });
    return {
      available: false,
      linuxAmd64: false,
      containerdSnapshotter: false,
      ok: false,
    };
  }
  let parsed: JsonObject = {};
  try {
    const raw: unknown = JSON.parse(info.stdout);
    if (isJsonObject(raw)) {
      parsed = raw;
    }
  } catch {
    parsed = {};
  }
  const architecture =
    typeof parsed["Architecture"] === "string" ? parsed["Architecture"] : undefined;
  const driver = typeof parsed["Driver"] === "string" ? parsed["Driver"] : undefined;
  const driverStatus = JSON.stringify(parsed["DriverStatus"] ?? "");
  const containerdSnapshotter =
    (driver?.toLowerCase().includes("containerd") ?? false) ||
    driverStatus.includes("io.containerd.snapshotter") ||
    driverStatus.includes("containerd.snapshotter");

  if (containerdSnapshotter) {
    issues.push({
      code: "docker_containerd_snapshotter",
      severity: "warning",
      message:
        "Docker containerd image store is enabled, which can drop layer pushes to registry.cloudflare.com (moby/moby#48214).",
      fix:
        deps.platform === "darwin"
          ? 'In Docker Desktop Settings -> General, disable "Use containerd for pulling and storing images" (or use Colima with `--runtime docker`).'
          : "Disable the containerd snapshotter in Docker daemon settings if image pushes stall.",
    });
  }

  let linuxAmd64 =
    architecture === "x86_64" ||
    architecture === "amd64" ||
    (architecture === undefined && deps.arch === "x64");
  if (!linuxAmd64) {
    const buildx = deps.exec("docker", ["buildx", "ls"], { cwd: deps.cwd, env: deps.env });
    if (buildx.status === 0 && buildx.stdout.includes("linux/amd64")) {
      linuxAmd64 = true;
    } else {
      issues.push({
        code: "docker_no_amd64",
        severity: "error",
        message: `Docker host is ${architecture ?? deps.arch} and does not advertise linux/amd64 build capability.`,
        fix: "Enable Rosetta/QEMU linux/amd64 emulation in Docker Desktop, OrbStack, or Colima.",
      });
    }
  }

  return {
    available: true,
    linuxAmd64,
    containerdSnapshotter,
    ...(architecture !== undefined && { architecture }),
    ...(driver !== undefined && { driver }),
    ok: linuxAmd64,
  };
}

async function checkCloudflareReadiness(
  deps: ReturnType<typeof resolvedDeps>,
  token: string,
  accountId: string,
  issues: Array<DoctorIssue>,
): Promise<NonNullable<DoctorReport["checks"]["cloudflare"]>> {
  const [subdomainRes, r2Res, containersRes] = await Promise.all([
    cfGet(deps.fetch, token, `/accounts/${encodeURIComponent(accountId)}/workers/subdomain`).catch(
      () => undefined,
    ),
    cfGet(deps.fetch, token, `/accounts/${encodeURIComponent(accountId)}/r2/buckets`).catch(
      () => undefined,
    ),
    cfGet(
      deps.fetch,
      token,
      `/accounts/${encodeURIComponent(accountId)}/containers/applications`,
    ).catch(() => undefined),
  ]);

  let workersDevSubdomain: string | undefined;
  let subdomainOk = false;
  if (
    subdomainRes?.ok &&
    isJsonObject(subdomainRes.result) &&
    typeof subdomainRes.result["subdomain"] === "string" &&
    subdomainRes.result["subdomain"] !== ""
  ) {
    workersDevSubdomain = subdomainRes.result["subdomain"];
    subdomainOk = true;
  } else if (subdomainRes?.status === 404 || subdomainRes?.errors.some((e) => e.code === 10_007)) {
    issues.push({
      code: "workers_subdomain_missing",
      severity: "error",
      message: `No workers.dev subdomain is registered for account ${accountId}.`,
      fix: "Register a workers.dev subdomain in the Cloudflare dashboard before deploying.",
      url: `https://dash.cloudflare.com/${accountId}/workers-and-pages`,
    });
  } else {
    issues.push({
      code: "workers_subdomain_check_failed",
      severity: "warning",
      message: `Could not verify workers.dev subdomain for account ${accountId}${subdomainRes ? ` (HTTP ${subdomainRes.status})` : ""}.`,
      url: `https://dash.cloudflare.com/${accountId}/workers-and-pages`,
    });
  }

  let r2Enabled: boolean | undefined;
  if (r2Res?.ok) {
    r2Enabled = true;
  } else if (
    r2Res?.errors.some(
      (e) => e.code === 10_042 || (e.message?.toLowerCase().includes("enable r2") ?? false),
    ) ||
    r2Res?.status === 403
  ) {
    r2Enabled = false;
    issues.push({
      code: "r2_not_enabled",
      severity: "error",
      message: `R2 Object Storage is not enabled on account ${accountId}.`,
      fix: "Enable R2 in the Cloudflare dashboard before deploying.",
      url: `https://dash.cloudflare.com/${accountId}/r2/overview`,
    });
  } else if (r2Res !== undefined) {
    issues.push({
      code: "r2_check_failed",
      severity: "warning",
      message: `Could not verify R2 activation for account ${accountId} (HTTP ${r2Res.status}).`,
      url: `https://dash.cloudflare.com/${accountId}/r2/overview`,
    });
  }

  let containersReady: boolean | undefined;
  if (containersRes?.ok) {
    containersReady = true;
  } else if (
    containersRes?.status === 402 ||
    containersRes?.status === 403 ||
    containersRes?.errors.some((e) => /paid|plan|entitle|container/i.test(e.message ?? ""))
  ) {
    containersReady = false;
    issues.push({
      code: "workers_paid_required",
      severity: "error",
      message: `Workers Paid / Containers access is not active on account ${accountId}.`,
      fix: "Upgrade the account to Workers Paid ($5/mo) in the Cloudflare dashboard.",
      url: `https://dash.cloudflare.com/${accountId}/workers/plans`,
    });
  } else if (containersRes !== undefined) {
    issues.push({
      code: "containers_check_failed",
      severity: "warning",
      message: `Could not verify Workers Paid / Containers readiness for account ${accountId} (HTTP ${containersRes.status}).`,
      url: `https://dash.cloudflare.com/${accountId}/workers/plans`,
    });
  }

  return {
    accountId,
    ...(workersDevSubdomain !== undefined && { workersDevSubdomain }),
    ...(r2Enabled !== undefined && { r2Enabled }),
    ...(containersReady !== undefined && { containersReady }),
    ok: subdomainOk && r2Enabled !== false && containersReady !== false,
  };
}

type CliConfigRead = {
  present: boolean;
  url?: string;
  token?: string;
  mode?: string;
  error?: string;
};

function readCliConfigFile(configPath: string): CliConfigRead {
  if (!existsSync(configPath)) {
    return { present: false };
  }
  const modeBits = statSync(configPath).mode & 0o777;
  const mode = `0${modeBits.toString(8).padStart(3, "0")}`;
  try {
    const parsed: unknown = JSON.parse(readFileSync(configPath, "utf8"));
    if (!isJsonObject(parsed)) {
      return { present: true, mode, error: `Invalid JSON object in ${configPath}` };
    }
    const url = typeof parsed["url"] === "string" ? parsed["url"].replace(/\/$/, "") : undefined;
    const token = typeof parsed["token"] === "string" ? parsed["token"] : undefined;
    if (!url || !token) {
      return { present: true, mode, url, error: `Missing url or token in ${configPath}` };
    }
    return { present: true, mode, url, token };
  } catch (error) {
    return { present: true, mode, error: formatError(error) };
  }
}

/** Read-only preflight check for local onboarding and deployment readiness. Never prints secret bytes. */
export async function runDoctor(args: Array<string>, rawDeps?: OnboardDeps): Promise<DoctorReport> {
  const rest = [...args];
  const asJson = takeFlag(rest, "--json");
  rejectExtra(rest, "usage: cloud-agents doctor [--json]");

  const deps = resolvedDeps(rawDeps);
  const issues: Array<DoctorIssue> = [];

  const requiredNode = readRequiredNode(deps.cwd);
  const nodeOk = isVersionAtLeast(deps.nodeVersion, requiredNode);
  if (!nodeOk) {
    issues.push({
      code: "node_version",
      severity: "error",
      message: `Node ${deps.nodeVersion} is older than required ${requiredNode} (.node-version).`,
      fix: `Install Node ${requiredNode} with fnm, mise, or nvm (\`nvm use\` / \`fnm use\`).`,
    });
  }

  const nodeModulesPresent = existsSync(join(deps.cwd, "node_modules"));
  if (!nodeModulesPresent) {
    issues.push({
      code: "node_modules_missing",
      severity: "error",
      message: "Dependencies are not installed (node_modules is missing).",
      fix: "Run `npm ci --ignore-scripts`.",
    });
  }

  const docker = checkDocker(deps, issues);

  const envPath = join(deps.cwd, ".env");
  const envPresent = existsSync(envPath);
  const envValues = readDotEnv(envPath);
  const secretsLocalPresent = existsSync(join(deps.cwd, ".secrets.local"));
  const envAccountId = envValues["CLOUDFLARE_ACCOUNT_ID"]?.trim() || undefined;
  const envOwner = envValues["CLOUD_AGENTS_OWNER"]?.trim() || undefined;
  let ownerValid: boolean | undefined;
  let envOk = true;

  if (!envPresent) {
    issues.push({
      code: "env_missing",
      severity: "info",
      message: ".env does not exist yet.",
      fix: "Run `node cli/cloud-agents.ts init --account <id> --owner <handle>`.",
    });
  } else {
    if (envAccountId === undefined) {
      envOk = false;
      issues.push({
        code: "env_missing_account_id",
        severity: "error",
        message: "CLOUDFLARE_ACCOUNT_ID is missing in .env.",
        fix: "Set CLOUDFLARE_ACCOUNT_ID in .env or re-run `cloud-agents init`.",
      });
    }
    if (envOwner === undefined) {
      envOk = false;
      issues.push({
        code: "env_missing_owner",
        severity: "error",
        message: "CLOUD_AGENTS_OWNER is missing in .env.",
        fix: "Set CLOUD_AGENTS_OWNER in .env or re-run `cloud-agents init`.",
      });
    } else {
      try {
        validateOwnerHandle(envOwner);
        ownerValid = true;
      } catch (error) {
        ownerValid = false;
        envOk = false;
        issues.push({
          code: "env_invalid_owner",
          severity: "error",
          message: formatError(error),
          fix: "Update CLOUD_AGENTS_OWNER in .env to a valid lowercase handle.",
        });
      }
    }
  }

  const rawAccessDomain = envValues["ACCESS_TEAM_DOMAIN"] ?? "";
  const accessTeamDomainNeedsNormalization =
    rawAccessDomain.trim() !== "" &&
    normalizeAccessTeamDomain(rawAccessDomain) !== rawAccessDomain.trim();
  if (accessTeamDomainNeedsNormalization) {
    issues.push({
      code: "env_access_team_domain_url",
      severity: "warning",
      message: `ACCESS_TEAM_DOMAIN should be a bare hostname (e.g. "${normalizeAccessTeamDomain(rawAccessDomain)}"), without https:// or a trailing slash.`,
      fix: `Set ACCESS_TEAM_DOMAIN=${normalizeAccessTeamDomain(rawAccessDomain)} in .env.`,
    });
  }

  const accessKeys = ["ACCESS_TEAM_DOMAIN", "ACCESS_AUD", "ACCESS_EMAILS"] as const;
  const setAccess = accessKeys.filter((key) => (envValues[key]?.trim() ?? "") !== "");
  const missingAccess = accessKeys.filter((key) => (envValues[key]?.trim() ?? "") === "");
  const partialAccessVars =
    setAccess.length > 0 && missingAccess.length > 0 ? [...missingAccess] : undefined;
  if (partialAccessVars !== undefined) {
    issues.push({
      code: "env_partial_access",
      severity: "warning",
      message: `Cloudflare Access is only partially configured in .env; missing: ${partialAccessVars.join(", ")}.`,
      fix: "Set all three ACCESS_TEAM_DOMAIN, ACCESS_AUD, and ACCESS_EMAILS, or leave all three blank.",
    });
  }

  if (secretsLocalPresent) {
    issues.push({
      code: "secrets_local_present",
      severity: "info",
      message:
        ".secrets.local is present and will be uploaded and removed by `cloud-agents deploy`.",
    });
  }

  const cfAuth = resolveCloudflareAuth(deps);
  const ambientTokenOverride = cfAuth?.source === "env";
  if (ambientTokenOverride) {
    issues.push({
      code: "ambient_cloudflare_token",
      severity: "info",
      message: "CLOUDFLARE_API_TOKEN is set in the environment and overrides Wrangler OAuth login.",
    });
  }

  const accounts: Array<CloudflareAccountSummary> = [];
  let wranglerAuthOk = false;
  if (cfAuth === undefined) {
    issues.push({
      code: "wrangler_not_logged_in",
      severity: "error",
      message: "Wrangler is not signed in and CLOUDFLARE_API_TOKEN is not set.",
      fix: "Run `npx wrangler login`.",
    });
  } else {
    try {
      const accountRes = await cfGet(deps.fetch, cfAuth.token, "/accounts");
      if (accountRes.ok && Array.isArray(accountRes.result)) {
        wranglerAuthOk = true;
        for (const item of accountRes.result) {
          if (
            isJsonObject(item) &&
            typeof item["id"] === "string" &&
            typeof item["name"] === "string"
          ) {
            accounts.push({ id: item["id"], name: item["name"] });
          }
        }
      } else {
        issues.push({
          code: "wrangler_auth_failed",
          severity: "error",
          message: `Cloudflare API rejected credentials (HTTP ${accountRes.status}).`,
          fix:
            cfAuth.source === "env"
              ? "Check CLOUDFLARE_API_TOKEN or unset it and run `npx wrangler login`."
              : "Run `npx wrangler login` to refresh your sign-in.",
        });
      }
    } catch (error) {
      issues.push({
        code: "wrangler_auth_failed",
        severity: "error",
        message: `Could not reach Cloudflare API: ${formatError(error)}`,
      });
    }
  }

  const targetAccountId =
    envAccountId ??
    deps.env["CLOUDFLARE_ACCOUNT_ID"]?.trim() ??
    (accounts.length === 1 ? accounts[0]?.id : undefined);
  let cloudflare: DoctorReport["checks"]["cloudflare"];
  if (cfAuth !== undefined && wranglerAuthOk && targetAccountId) {
    cloudflare = await checkCloudflareReadiness(deps, cfAuth.token, targetAccountId, issues);
  }

  const configPath = join(deps.configDir, "config.json");
  const configRead = readCliConfigFile(configPath);
  const cliConfigOk = !configRead.present || configRead.error === undefined;
  if (!configRead.present) {
    issues.push({
      code: "cli_config_missing",
      severity: "info",
      message: `${configPath} does not exist yet.`,
      fix: "Run `cloud-agents init` (or `cloud-agents config <url>`) after deployment.",
    });
  } else if (configRead.error !== undefined) {
    issues.push({
      code: "cli_config_invalid",
      severity: "error",
      message: configRead.error,
      fix: `Fix or regenerate ${configPath} with \`cloud-agents config <url>\`.`,
    });
  } else if (configRead.mode !== undefined && (Number.parseInt(configRead.mode, 8) & 0o077) !== 0) {
    issues.push({
      code: "cli_config_permissions",
      severity: "warning",
      message: `${configPath} has permissions ${configRead.mode}; recommended is 0600.`,
      fix: `Run \`chmod 600 ${configPath}\`.`,
    });
  }

  const liveUrl = deps.env["CLOUD_AGENTS_URL"]?.trim().replace(/\/$/, "") || configRead.url;
  const liveToken = deps.env["CLOUD_AGENTS_TOKEN"]?.trim() || configRead.token;
  let deployment: DoctorReport["checks"]["deployment"];
  if (liveUrl && liveToken) {
    deployment = await probeLiveDeployment(deps.fetch, liveUrl, liveToken, issues);
  }

  const report: DoctorReport = {
    ok: issues.every((issue) => issue.severity !== "error"),
    checks: {
      node: { current: deps.nodeVersion, required: requiredNode, ok: nodeOk },
      nodeModules: { present: nodeModulesPresent, ok: nodeModulesPresent },
      docker,
      wrangler: {
        authenticated: wranglerAuthOk,
        authSource: cfAuth?.source ?? "none",
        accounts,
        ambientTokenOverride,
        ok: wranglerAuthOk,
      },
      ...(cloudflare !== undefined && { cloudflare }),
      envFile: {
        present: envPresent,
        ...(envAccountId !== undefined && { accountId: envAccountId }),
        ...(envOwner !== undefined && { owner: envOwner }),
        ...(ownerValid !== undefined && { ownerValid }),
        ...(accessTeamDomainNeedsNormalization && { accessTeamDomainNeedsNormalization }),
        ...(partialAccessVars !== undefined && { partialAccessVars }),
        secretsLocalPresent,
        ok: envOk,
      },
      cliConfig: {
        path: configPath,
        present: configRead.present,
        ...(configRead.url !== undefined && { url: configRead.url }),
        hasToken: configRead.token !== undefined && configRead.token !== "",
        ...(configRead.mode !== undefined && { mode: configRead.mode }),
        ok: cliConfigOk,
      },
      ...(deployment !== undefined && { deployment }),
    },
    issues,
  };

  if (asJson) {
    deps.stdout(JSON.stringify(report, null, 2));
  } else {
    printDoctorReport(report, deps.stdout);
  }
  return report;
}

async function probeLiveDeployment(
  fetchImpl: typeof globalThis.fetch,
  url: string,
  token: string,
  issues: Array<DoctorIssue>,
): Promise<NonNullable<DoctorReport["checks"]["deployment"]>> {
  const headers = { authorization: `Bearer ${token}` };
  try {
    const whoamiRes = await fetchImpl(`${url}/whoami`, {
      headers,
      signal: AbortSignal.timeout(5000),
    });
    if (!whoamiRes.ok) {
      return { url, reachable: false };
    }
    const whoami: unknown = await whoamiRes.json();
    const owner =
      isJsonObject(whoami) && typeof whoami["owner"] === "string" ? whoami["owner"] : undefined;
    const role =
      isJsonObject(whoami) && typeof whoami["role"] === "string" ? whoami["role"] : undefined;

    const [modelsRes, revisionRes, credsRes] = await Promise.all([
      fetchImpl(`${url}/models`, { headers, signal: AbortSignal.timeout(5000) }).catch(
        () => undefined,
      ),
      fetchImpl(`${url}/revision`, { headers, signal: AbortSignal.timeout(5000) }).catch(
        () => undefined,
      ),
      fetchImpl(`${url}/credentials`, { headers, signal: AbortSignal.timeout(5000) }).catch(
        () => undefined,
      ),
    ]);

    let modelCount: number | undefined;
    if (modelsRes?.ok) {
      const parsed: unknown = await modelsRes.json();
      if (isJsonObject(parsed) && Array.isArray(parsed["models"])) {
        modelCount = parsed["models"].length;
      }
    }
    let revision: string | undefined;
    if (revisionRes?.ok) {
      const parsed: unknown = await revisionRes.json();
      if (isJsonObject(parsed) && typeof parsed["worker"] === "string") {
        revision = parsed["worker"];
      }
    }
    let providers: Array<string> | undefined;
    if (credsRes?.ok) {
      const parsed: unknown = await credsRes.json();
      if (Array.isArray(parsed)) {
        providers = parsed
          .filter(isJsonObject)
          .flatMap((row) => (typeof row["provider"] === "string" ? [row["provider"]] : []));
      }
    }
    if (modelCount === 0) {
      issues.push({
        code: "no_models_configured",
        severity: "info",
        message: "No model providers are configured yet on the deployed Worker.",
        fix: "Run `cloud-agents login <provider>` or `cloud-agents creds key <provider>`.",
      });
    }
    return {
      url,
      reachable: true,
      ...(owner !== undefined && { owner }),
      ...(role !== undefined && { role }),
      ...(revision !== undefined && { revision }),
      ...(modelCount !== undefined && { modelCount }),
      ...(providers !== undefined && { providers }),
    };
  } catch {
    return { url, reachable: false };
  }
}

const statusMark = (ok: boolean): string => (ok ? "OK" : "FAIL");

function printDoctorReport(report: DoctorReport, out: (line: string) => void): void {
  const { checks } = report;
  out(
    `Node:         [${statusMark(checks.node.ok)}] ${checks.node.current} (required >= ${checks.node.required})`,
  );
  out(
    `Dependencies: [${statusMark(checks.nodeModules.ok)}] ${checks.nodeModules.present ? "node_modules present" : "missing"}`,
  );
  out(
    `Docker:       [${statusMark(checks.docker.ok)}] ${
      checks.docker.available
        ? `running (${checks.docker.architecture ?? "unknown"}, amd64=${checks.docker.linuxAmd64 ? "yes" : "no"}${checks.docker.containerdSnapshotter ? ", containerd-snapshotter" : ""})`
        : "unavailable"
    }`,
  );
  out(
    `Cloudflare:   [${statusMark(checks.wrangler.ok)}] ${
      checks.wrangler.authenticated
        ? `authenticated via ${checks.wrangler.authSource} (${checks.wrangler.accounts.length} account${checks.wrangler.accounts.length === 1 ? "" : "s"})`
        : "not signed in"
    }`,
  );
  for (const account of checks.wrangler.accounts) {
    out(`              - ${account.id} (${account.name})`);
  }
  if (checks.cloudflare !== undefined) {
    const cf = checks.cloudflare;
    out(
      `Account:      [${statusMark(cf.ok)}] ${cf.accountId} (workers.dev=${cf.workersDevSubdomain ?? "missing"}, R2=${cf.r2Enabled === true ? "enabled" : cf.r2Enabled === false ? "disabled" : "unknown"}, Paid/Containers=${cf.containersReady === true ? "ready" : cf.containersReady === false ? "missing" : "unknown"})`,
    );
  }
  out(
    `.env:         [${statusMark(checks.envFile.ok)}] ${
      checks.envFile.present
        ? `present (account=${checks.envFile.accountId ?? "missing"}, owner=${checks.envFile.owner ?? "missing"})`
        : "not created yet"
    }`,
  );
  out(
    `CLI config:   [${statusMark(checks.cliConfig.ok)}] ${
      checks.cliConfig.present
        ? `${checks.cliConfig.path} (${checks.cliConfig.url ?? "no url"}, token=${checks.cliConfig.hasToken ? "saved" : "missing"}, mode=${checks.cliConfig.mode ?? "?"})`
        : "not created yet"
    }`,
  );
  if (checks.deployment !== undefined) {
    const d = checks.deployment;
    out(
      `Deployment:   ${d.reachable ? `reachable (${d.url}, owner=${d.owner ?? "?"}, models=${d.modelCount ?? "?"})` : `not reachable yet (${d.url})`}`,
    );
  }
  if (report.issues.length > 0) {
    out("");
    for (const issue of report.issues) {
      out(`[${issue.severity.toUpperCase()}] ${issue.code}: ${issue.message}`);
      if (issue.fix !== undefined) {
        out(`  Fix: ${issue.fix}`);
      }
      if (issue.url !== undefined) {
        out(`  URL: ${issue.url}`);
      }
    }
  }
}

export type InitResult = {
  accountId: string;
  owner: string;
  workerUrl: string;
  envPath: string;
  secretsPath: string;
  configPath: string;
  backupProfileKeyPath?: string;
  reusedSecrets: boolean;
};

function writeAtomicSecretFile(targetPath: string, content: string): void {
  const dir = dirname(targetPath);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  if (existsSync(targetPath) && lstatSync(targetPath).isSymbolicLink()) {
    throw new Error(`Refusing to write secret file through symlink: ${targetPath}`);
  }
  const tmpPath = join(
    dir,
    `.${basename(targetPath)}.${process.pid}.${randomBytes(8).toString("hex")}.tmp`,
  );
  const flags =
    fsConstants.O_CREAT | fsConstants.O_EXCL | fsConstants.O_WRONLY | (fsConstants.O_NOFOLLOW ?? 0);
  let fd: number | undefined;
  try {
    fd = openSync(tmpPath, flags, 0o600);
    writeFileSync(fd, content, "utf8");
    closeSync(fd);
    fd = undefined;
    renameSync(tmpPath, targetPath);
  } catch (error: unknown) {
    if (fd !== undefined) {
      try {
        closeSync(fd);
      } catch {
        // Best-effort close on error.
      }
    }
    try {
      unlinkSync(tmpPath);
    } catch {
      // Best-effort cleanup of temp file.
    }
    throw error;
  }
}

/** Secret-safe initialization: writes `.env`, `0600` `.secrets.local`, and `0600` CLI config without printing any secret bytes. */
export async function runInit(args: Array<string>, rawDeps?: OnboardDeps): Promise<InitResult> {
  const rest = [...args];
  const accountId = takeOption(rest, "--account");
  const rawOwner = takeOption(rest, "--owner");
  const backupProfileKey = takeOption(rest, "--backup-profile-key");
  const givenSubdomain = takeOption(rest, "--subdomain");
  const force = takeFlag(rest, "--force") || takeFlag(rest, "--rotate-secrets");
  rejectExtra(
    rest,
    "usage: cloud-agents init --account <id> --owner <handle> [--backup-profile-key <path>] [--subdomain <sub>] [--force|--rotate-secrets]",
  );

  if (!accountId || !ACCOUNT_ID_PATTERN.test(accountId)) {
    throw new Error("Provide a valid Cloudflare account id with --account <id>.");
  }
  if (!rawOwner) {
    throw new Error("Provide an owner handle with --owner <handle>.");
  }
  const owner = validateOwnerHandle(rawOwner);

  const deps = resolvedDeps(rawDeps);
  let subdomain: string;
  if (givenSubdomain !== undefined) {
    if (!SUBDOMAIN_PATTERN.test(givenSubdomain)) {
      throw new Error(`Invalid workers.dev subdomain "${givenSubdomain}".`);
    }
    subdomain = givenSubdomain.toLowerCase();
  } else {
    const auth = resolveCloudflareAuth(deps);
    if (auth === undefined) {
      throw new Error(
        "Wrangler is not signed in and CLOUDFLARE_API_TOKEN is not set. Run `npx wrangler login` first.",
      );
    }
    const subRes = await cfGet(
      deps.fetch,
      auth.token,
      `/accounts/${encodeURIComponent(accountId)}/workers/subdomain`,
    );
    if (
      !subRes.ok ||
      !isJsonObject(subRes.result) ||
      typeof subRes.result["subdomain"] !== "string" ||
      subRes.result["subdomain"] === ""
    ) {
      throw new Error(
        `No workers.dev subdomain found for account ${accountId}. Register one at https://dash.cloudflare.com/${accountId}/workers-and-pages and re-run init.`,
      );
    }
    subdomain = subRes.result["subdomain"];
  }

  const workerName = deps.env["CLOUD_AGENTS_WORKER"] || "cloud-agents";
  const workerUrl = `https://${workerName}.${subdomain}.workers.dev`;

  const envPath = join(deps.cwd, ".env");
  const envExisted = existsSync(envPath);
  const existingEnv = envExisted ? readDotEnv(envPath) : {};
  const envAlreadyInitialized =
    Boolean(existingEnv["CLOUDFLARE_ACCOUNT_ID"]?.trim()) &&
    Boolean(existingEnv["CLOUD_AGENTS_OWNER"]?.trim());
  const updatedEnv = upsertDotEnv(
    envExisted ? readFileSync(envPath, "utf8") : "",
    {
      CLOUDFLARE_ACCOUNT_ID: accountId,
      CLOUD_AGENTS_OWNER: owner,
    },
    {
      KNOWLEDGE_BASE: "off",
    },
  );
  writeAtomicSecretFile(envPath, updatedEnv);

  const secretsPath = join(deps.cwd, ".secrets.local");
  const configPath = join(deps.configDir, "config.json");

  let existingConfigToken: string | undefined;
  if (existsSync(configPath)) {
    try {
      const parsed: unknown = JSON.parse(readFileSync(configPath, "utf8"));
      if (
        isJsonObject(parsed) &&
        typeof parsed["url"] === "string" &&
        parsed["url"].replace(/\/$/, "") === workerUrl &&
        typeof parsed["token"] === "string" &&
        parsed["token"].length >= 32
      ) {
        existingConfigToken = parsed["token"];
      }
    } catch {
      // Ignore malformed config.json.
    }
  }

  let apiToken: string | undefined;
  let profileKey: string | undefined;
  let reusedSecrets = false;
  let preservedDeployedCredentials = false;

  if (!force && existsSync(secretsPath)) {
    const existing = readDotEnv(secretsPath);
    const existingToken = existing["API_TOKEN"]?.trim();
    const existingProfileKey = existing["PROFILE_KEY"]?.trim();
    if (
      existingToken !== undefined &&
      existingToken.length >= 32 &&
      existingProfileKey !== undefined &&
      HEX_64.test(existingProfileKey)
    ) {
      apiToken = existingToken;
      profileKey = existingProfileKey;
      reusedSecrets = true;
    }
  } else if (
    !force &&
    !existsSync(secretsPath) &&
    (existingConfigToken !== undefined || envAlreadyInitialized)
  ) {
    reusedSecrets = true;
    preservedDeployedCredentials = true;
  }

  let backupProfileKeyPath: string | undefined;
  if (preservedDeployedCredentials) {
    deps.stdout(
      `Wrote ${envPath} (CLOUDFLARE_ACCOUNT_ID=${accountId}, CLOUD_AGENTS_OWNER=${owner}, KNOWLEDGE_BASE=off)`,
    );
    deps.stdout(
      `Kept existing deployment credentials (did not rotate API_TOKEN/PROFILE_KEY or overwrite ${configPath}; pass --force or --rotate-secrets to rotate).`,
    );
    if (backupProfileKey !== undefined) {
      deps.stdout(
        "Skipped --backup-profile-key because .secrets.local is no longer present (PROFILE_KEY is already deployed).",
      );
    }
  } else {
    if (apiToken === undefined || profileKey === undefined) {
      apiToken = toHex(deps.randomBytes(32));
      profileKey = toHex(deps.randomBytes(32));
      writeAtomicSecretFile(secretsPath, `API_TOKEN=${apiToken}\nPROFILE_KEY=${profileKey}\n`);
    }

    if (backupProfileKey !== undefined) {
      backupProfileKeyPath = resolve(deps.cwd, backupProfileKey);
      writeAtomicSecretFile(backupProfileKeyPath, `${profileKey}\n`);
    }

    writeAtomicSecretFile(
      configPath,
      `${JSON.stringify({ url: workerUrl, token: apiToken }, null, 2)}\n`,
    );

    deps.stdout(
      `Wrote ${envPath} (CLOUDFLARE_ACCOUNT_ID=${accountId}, CLOUD_AGENTS_OWNER=${owner}, KNOWLEDGE_BASE=off)`,
    );
    deps.stdout(
      `${reusedSecrets ? "Kept existing" : "Generated"} ${secretsPath} (0600): API_TOKEN (${apiToken.length} chars), PROFILE_KEY (${profileKey.length} hex chars)`,
    );
    if (backupProfileKeyPath !== undefined) {
      deps.stdout(`Backed up PROFILE_KEY to ${backupProfileKeyPath} (0600)`);
    }
    deps.stdout(`Saved ${configPath} (0600) for ${workerUrl}`);
    deps.stdout("Next: run `node cli/cloud-agents.ts deploy` to deploy and remove .secrets.local.");
  }

  return {
    accountId,
    owner,
    workerUrl,
    envPath,
    secretsPath,
    configPath,
    ...(backupProfileKeyPath !== undefined && { backupProfileKeyPath }),
    reusedSecrets,
  };
}

/** Runs preflight checks, executes `scripts/deploy.sh`, deletes `.secrets.local` only on success, and verifies `/whoami` and `/revision`. */
export async function runDeploy(
  args: Array<string>,
  rawDeps?: OnboardDeps,
): Promise<{ url: string; owner: string; revision: string; deletedSecrets: boolean }> {
  const rest = [...args];
  const first = takeFlag(rest, "--first");
  const skipPreflight = takeFlag(rest, "--skip-preflight");
  rejectExtra(rest, "usage: cloud-agents deploy [--first] [--skip-preflight]");

  const deps = resolvedDeps(rawDeps);
  const envValues = readDotEnv(join(deps.cwd, ".env"));
  const accountId =
    deps.env["CLOUDFLARE_ACCOUNT_ID"]?.trim() || envValues["CLOUDFLARE_ACCOUNT_ID"]?.trim();
  const owner = deps.env["CLOUD_AGENTS_OWNER"]?.trim() || envValues["CLOUD_AGENTS_OWNER"]?.trim();

  if (!accountId) {
    throw new Error(
      "CLOUDFLARE_ACCOUNT_ID is not set. Run `cloud-agents init --account <id> --owner <handle>` first.",
    );
  }
  if (!owner) {
    throw new Error(
      "CLOUD_AGENTS_OWNER is not set. Run `cloud-agents init --account <id> --owner <handle>` first.",
    );
  }
  validateOwnerHandle(owner);

  if (!skipPreflight) {
    const auth = resolveCloudflareAuth(deps);
    if (auth === undefined) {
      throw new Error(
        "Wrangler is not signed in and CLOUDFLARE_API_TOKEN is not set. Run `npx wrangler login` first.",
      );
    }
    const issues: Array<DoctorIssue> = [];
    const cf = await checkCloudflareReadiness(deps, auth.token, accountId, issues);
    const blockers = issues.filter((issue) => issue.severity === "error");
    if (!cf.ok && blockers.length > 0) {
      const summary = blockers
        .map((issue) => [issue.message, issue.fix, issue.url].filter(Boolean).join(" "))
        .join("\n");
      throw new Error(`Preflight failed before deploy:\n${summary}`);
    }
  }

  const secretsPath = join(deps.cwd, ".secrets.local");
  const hasSecretsFile = existsSync(secretsPath);
  const deployArgs = hasSecretsFile ? ["--secrets-file", ".secrets.local"] : [];
  const deployEnv: NodeJS.ProcessEnv = {
    ...deps.env,
    ...(first && { ALLOW_OUTDATED_DEPLOY: "1" }),
  };

  const status = deps.runDeploy(deployArgs, { cwd: deps.cwd, env: deployEnv });
  if (status !== 0) {
    throw new Error(
      `Deploy failed with exit code ${status}.${hasSecretsFile ? " Kept .secrets.local so generated secrets are not lost." : ""}`,
    );
  }

  let deletedSecrets = false;
  if (hasSecretsFile && existsSync(secretsPath)) {
    unlinkSync(secretsPath);
    deletedSecrets = true;
    deps.stdout("Removed .secrets.local after successful deploy.");
  }

  const configPath = join(deps.configDir, "config.json");
  const configRead = readCliConfigFile(configPath);
  const url = deps.env["CLOUD_AGENTS_URL"]?.trim().replace(/\/$/, "") || configRead.url;
  const token = deps.env["CLOUD_AGENTS_TOKEN"]?.trim() || configRead.token;
  if (!url || !token) {
    throw new Error(
      `Deploy succeeded, but ${configPath} is missing URL or token to verify /whoami and /revision.`,
    );
  }

  const headers = { authorization: `Bearer ${token}` };
  const whoamiRes = await deps.fetch(`${url}/whoami`, {
    headers,
    signal: AbortSignal.timeout(15_000),
  });
  if (!whoamiRes.ok) {
    throw new Error(`Post-deploy check GET /whoami failed: HTTP ${whoamiRes.status}`);
  }
  const whoami: unknown = await whoamiRes.json();
  if (!isJsonObject(whoami) || typeof whoami["owner"] !== "string") {
    throw new Error("Post-deploy check GET /whoami returned an unexpected payload.");
  }

  const revisionRes = await deps.fetch(`${url}/revision`, {
    headers,
    signal: AbortSignal.timeout(15_000),
  });
  if (!revisionRes.ok) {
    throw new Error(`Post-deploy check GET /revision failed: HTTP ${revisionRes.status}`);
  }
  const revisionBody: unknown = await revisionRes.json();
  const revision =
    isJsonObject(revisionBody) && typeof revisionBody["worker"] === "string"
      ? revisionBody["worker"]
      : "unknown";

  deps.stdout(
    `Verified ${url}: owner=${whoami["owner"]} role=${String(whoami["role"] ?? "unknown")} revision=${revision}`,
  );
  return {
    url,
    owner: whoami["owner"],
    revision,
    deletedSecrets,
  };
}

/** Lists configured models and providers from `GET /models`. */
export async function runModels(
  args: Array<string>,
  apiObject: (method: string, path: string, body?: unknown) => Promise<JsonObject>,
  stdout: (line: string) => void = (line) => console.log(line),
): Promise<void> {
  const rest = [...args];
  const asJson = takeFlag(rest, "--json");
  rejectExtra(rest, "usage: cloud-agents models [--json]");

  const data = await apiObject("GET", "/models");
  if (asJson) {
    stdout(JSON.stringify(data, null, 2));
    return;
  }
  const models = Array.isArray(data["models"]) ? data["models"].filter(isJsonObject) : [];
  if (models.length === 0) {
    stdout(
      "No models configured. Connect a provider with `cloud-agents login <provider>` or `cloud-agents creds key <provider>`.",
    );
    return;
  }
  const defaultInfo = isJsonObject(data["default"]) ? data["default"] : undefined;
  if (typeof defaultInfo?.["model"] === "string") {
    stdout(`Default: ${defaultInfo["model"]}`);
  }
  for (const model of models) {
    stdout(`${String(model["id"])}\t${String(model["provider"])}\t${String(model["name"])}`);
  }
}

function toHex(bytes: Uint8Array): string {
  return [...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

function upsertDotEnv(
  existing: string,
  required: Record<string, string>,
  defaults: Record<string, string>,
): string {
  const lines = existing === "" ? [] : existing.replaceAll("\r\n", "\n").split("\n");
  if (lines.at(-1) === "") {
    lines.pop();
  }
  const seen = new Set<string>();
  const updated = lines.map((line) => {
    const match = /^\s*(?:export\s+)?([A-Z0-9_]+)\s*=/.exec(line);
    const key = match?.[1];
    if (key === undefined) {
      return line;
    }
    seen.add(key);
    if (key in required) {
      return `${key}=${required[key]}`;
    }
    return line;
  });
  for (const [key, value] of Object.entries(required)) {
    if (!seen.has(key)) {
      updated.push(`${key}=${value}`);
      seen.add(key);
    }
  }
  for (const [key, value] of Object.entries(defaults)) {
    if (!seen.has(key)) {
      updated.push(`${key}=${value}`);
      seen.add(key);
    }
  }
  return `${updated.join("\n")}\n`;
}

function takeFlag(args: Array<string>, name: string): boolean {
  const index = args.indexOf(name);
  if (index === -1) {
    return false;
  }
  args.splice(index, 1);
  return true;
}

function takeOption(args: Array<string>, name: string): string | undefined {
  const index = args.indexOf(name);
  if (index === -1) {
    return undefined;
  }
  const value = args[index + 1];
  if (value === undefined || value.startsWith("--")) {
    throw new Error(`${name} needs a value`);
  }
  args.splice(index, 2);
  return value;
}

function rejectExtra(args: Array<string>, usage: string): void {
  if (args.length > 0) {
    const flagArg = args.find((arg) => arg.startsWith("--"));
    if (flagArg !== undefined) {
      throw new Error(`Unknown or repeated option ${flagArg}`);
    }
    throw new Error(usage);
  }
}
