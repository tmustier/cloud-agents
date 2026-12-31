import { execFileSync, spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import {
  closeSync,
  constants as fsConstants,
  existsSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join } from "node:path";
import type { JsonObject } from "@earendil-works/pi-durable";
import { portalDomainProblem } from "../scripts/portal-domain.ts";
import { normalizeOwnerId } from "../src/auth.ts";
import { jsonResult } from "../src/mcp/protocol.ts";
import type { McpResourceDefinition, McpToolDefinition } from "../src/mcp/protocol.ts";
import { assertNoRawSecretArgs, redactText } from "../src/mcp/redaction.ts";
import type { ApiClient } from "../src/mcp/remote-tools.ts";
import { formatError, isJsonObject, isJsonValue } from "../src/parse.ts";
import type { JsonValue } from "../src/parse.ts";
import { normalizeRunnerId } from "../src/runner-protocol.ts";
import { installRunnerCopy, runnerHome } from "./runner-copy.ts";
import { resolveLocalPiEnvBinary } from "./runner.ts";

export const ALLOWED_ENV_KEYS = new Set([
  "CLOUDFLARE_ACCOUNT_ID",
  "CLOUD_AGENTS_OWNER",
  "CLOUD_AGENTS_DOMAIN",
  "ACCESS_TEAM_DOMAIN",
  "ACCESS_AUD",
  "ACCESS_EMAILS",
  "PORTAL_DOMAIN",
  "FAST_STARTS",
  "SERVICE_REPO",
  "ANSWER_CHECK_REPOS",
  "KNOWLEDGE_BASE",
  "SHARED_INSTRUCTIONS_URL",
  "CLOUD_AGENTS_TIME_ZONE",
  "CLOUDFLARE_PLACEMENT",
  "MAP_TILE_LIGHT_URL",
  "MAP_TILE_DARK_URL",
  "MAP_TILE_ATTRIBUTION",
  "VISITS_D1_ID",
  "VISITS_D1_NAME",
  "LAUNCHD_LABEL_PREFIX",
]);

const KNOWN_SECRET_ENV_KEYS = new Set([
  "API_TOKEN",
  "PROFILE_KEY",
  "CLOUDFLARE_API_TOKEN",
  "CLOUD_AGENTS_TOKEN",
  "ANTHROPIC_API_KEY",
  "OPENAI_API_KEY",
  "SLACK_BOT_TOKEN",
  "SLACK_SIGNING_SECRET",
  "E2B_API_KEY",
  "SAIL_API_KEY",
]);

export type OnboardingContext = {
  repoDir: string;
  configDir: string;
  api: ApiClient;
  rememberSecret?: (value: string) => void;
};

export type OnboardingSurface = {
  tools: Array<McpToolDefinition>;
  resources: Array<McpResourceDefinition>;
};

const TEXT_DECODER = new TextDecoder();

function parseJsonBody(bytes: Uint8Array): JsonValue {
  const parsed: unknown = JSON.parse(TEXT_DECODER.decode(bytes));
  if (!isJsonValue(parsed)) {
    throw new Error("Invalid JSON body");
  }
  return parsed;
}

export function bootstrapSecretsPath(configDir: string): string {
  return join(configDir, "bootstrap-secrets.env");
}

export function cliConfigPath(configDir: string): string {
  return join(configDir, "config.json");
}

export function runnersDirPath(configDir: string): string {
  return join(configDir, "runners");
}

export function sha256Prefix(value: string): string {
  return createHash("sha256").update(value).digest("hex").slice(0, 12);
}

const ACCOUNT_ID_PATTERN = /^[a-f0-9]{32}$/i;

function hasControlChars(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) {
      return true;
    }
  }
  return false;
}

function escapeRegExp(value: string): string {
  return value.replaceAll(/[.*+?^${}()|[\]\\]/g, String.raw`\$&`);
}

/** Parses simple KEY=VALUE lines from an env file (ignoring comments and blank lines). */
export function parseEnvContent(text: string): Map<string, string> {
  const map = new Map<string, string>();
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (line === "" || line.startsWith("#")) {
      continue;
    }
    const eq = line.indexOf("=");
    if (eq <= 0) {
      continue;
    }
    const key = line.slice(0, eq).trim();
    let value = line.slice(eq + 1).trim();
    if (value.startsWith("'") && value.endsWith("'") && value.length >= 2) {
      value = value.slice(1, -1).replaceAll(String.raw`'\''`, "'");
    } else if (value.startsWith('"') && value.endsWith('"') && value.length >= 2) {
      value = value.slice(1, -1);
    }
    map.set(key, value);
  }
  return map;
}

function formatEnvValue(value: string): string {
  if (value === "") {
    return "";
  }
  return /^[A-Za-z0-9._:/@-]+$/.test(value)
    ? value
    : `'${value.replaceAll("'", String.raw`'\''`)}'`;
}

/** Updates keys in an existing .env file while preserving comments and untouched lines. */
export function updateEnvContent(
  existing: string,
  setValues: ReadonlyMap<string, string>,
  unsetKeys: ReadonlySet<string>,
): string {
  const seen = new Set<string>();
  const lines = existing === "" ? [] : existing.split(/\r?\n/);
  const out: Array<string> = [];

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (trimmed === "" || trimmed.startsWith("#")) {
      out.push(rawLine);
      continue;
    }
    const eq = trimmed.indexOf("=");
    if (eq <= 0) {
      out.push(rawLine);
      continue;
    }
    const key = trimmed.slice(0, eq).trim();
    if (unsetKeys.has(key)) {
      continue;
    }
    if (setValues.has(key)) {
      seen.add(key);
      out.push(`${key}=${formatEnvValue(setValues.get(key) ?? "")}`);
      continue;
    }
    out.push(rawLine);
  }

  for (const [key, value] of setValues) {
    if (!seen.has(key)) {
      out.push(`${key}=${formatEnvValue(value)}`);
    }
  }

  const joined = out.join("\n").replace(/\n+$/, "");
  return joined === "" ? "" : `${joined}\n`;
}

type EnvFileState = { raw: string; map: Map<string, string>; exists: boolean };
type ExecOutcome = { ok: boolean; stdout: string; stderr: string };
type EnvValidation = {
  problems: Array<string>;
  warnings: Array<string>;
  disallowedKeys: Array<string>;
};
type WranglerStatus = { loggedIn: boolean; note: string };
type CliConfigSummary = { present: boolean; url?: string; path: string };

function readEnvFile(repoDir: string): EnvFileState {
  const path = join(repoDir, ".env");
  if (!existsSync(path)) {
    return { raw: "", map: new Map(), exists: false };
  }
  const raw = readFileSync(path, "utf8");
  return { raw, map: parseEnvContent(raw), exists: true };
}

function writeSecureFile(filePath: string, content: string): void {
  const dir = dirname(filePath);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  if (existsSync(filePath) && lstatSync(filePath).isSymbolicLink()) {
    throw new Error(`Refusing to write secret file through symlink: ${filePath}`);
  }
  const tmpPath = join(
    dir,
    `.${basename(filePath)}.${process.pid}.${randomBytes(8).toString("hex")}.tmp`,
  );
  const flags =
    fsConstants.O_CREAT | fsConstants.O_EXCL | fsConstants.O_WRONLY | (fsConstants.O_NOFOLLOW ?? 0);
  let fd: number | undefined;
  try {
    fd = openSync(tmpPath, flags, 0o600);
    writeFileSync(fd, content, "utf8");
    closeSync(fd);
    fd = undefined;
    renameSync(tmpPath, filePath);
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

function tryExec(
  command: string,
  args: ReadonlyArray<string>,
  cwd?: string,
  timeoutMs = 15_000,
): ExecOutcome {
  try {
    const stdout = execFileSync(command, args, {
      cwd,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      timeout: timeoutMs,
    });
    return { ok: true, stdout, stderr: "" };
  } catch (error: unknown) {
    const stderr =
      typeof error === "object" &&
      error !== null &&
      "stderr" in error &&
      typeof error.stderr === "string"
        ? error.stderr
        : formatError(error);
    const stdout =
      typeof error === "object" &&
      error !== null &&
      "stdout" in error &&
      typeof error.stdout === "string"
        ? error.stdout
        : "";
    return { ok: false, stdout, stderr };
  }
}

function validateEnvMap(envMap: ReadonlyMap<string, string>): EnvValidation {
  const problems: Array<string> = [];
  const warnings: Array<string> = [];
  const disallowedKeys: Array<string> = [];

  for (const key of envMap.keys()) {
    if (!ALLOWED_ENV_KEYS.has(key)) {
      disallowedKeys.push(key);
      if (KNOWN_SECRET_ENV_KEYS.has(key)) {
        warnings.push(
          `Secret key "${key}" is present in .env. Remove it from .env and use onboarding_prepare_secrets (0600 file outside git) instead.`,
        );
      }
    }
  }

  const accountId = envMap.get("CLOUDFLARE_ACCOUNT_ID")?.trim() ?? "";
  if (accountId === "") {
    problems.push("CLOUDFLARE_ACCOUNT_ID is not set in .env.");
  } else if (!ACCOUNT_ID_PATTERN.test(accountId)) {
    problems.push("CLOUDFLARE_ACCOUNT_ID must be a 32-character hex string.");
  }

  const owner = envMap.get("CLOUD_AGENTS_OWNER")?.trim() ?? "";
  if (owner === "") {
    problems.push("CLOUD_AGENTS_OWNER is not set in .env.");
  } else {
    try {
      normalizeOwnerId(owner);
    } catch (error: unknown) {
      problems.push(formatError(error));
    }
  }

  const domain = envMap.get("CLOUD_AGENTS_DOMAIN")?.trim() || undefined;
  const portalDomain = envMap.get("PORTAL_DOMAIN")?.trim() || undefined;
  if (portalDomain !== undefined && portalDomain !== "off") {
    const problem = portalDomainProblem(portalDomain, domain);
    if (problem !== undefined) {
      problems.push(problem);
    }
  }

  const accessFields = ["ACCESS_TEAM_DOMAIN", "ACCESS_AUD", "ACCESS_EMAILS"].filter(
    (k) => (envMap.get(k)?.trim() ?? "") !== "",
  );
  if (accessFields.length > 0 && accessFields.length < 3) {
    warnings.push(
      `Only ${accessFields.join(", ")} set for Cloudflare Access; all three (ACCESS_TEAM_DOMAIN, ACCESS_AUD, ACCESS_EMAILS) are required to enable browser sign-in.`,
    );
  }

  return { problems, warnings, disallowedKeys };
}

function checkWranglerLogin(repoDir: string): WranglerStatus {
  const localWrangler = join(repoDir, "node_modules", ".bin", "wrangler");
  const bin = existsSync(localWrangler) ? localWrangler : "wrangler";
  const result = tryExec(bin, ["auth", "token", "--json"], repoDir, 10_000);
  if (!result.ok) {
    return {
      loggedIn: false,
      note: "Wrangler is not signed in. Run `npx wrangler login` in a terminal.",
    };
  }
  try {
    const parsed: unknown = JSON.parse(result.stdout);
    if (isJsonObject(parsed) && typeof parsed["token"] === "string" && parsed["token"] !== "") {
      return { loggedIn: true, note: "Wrangler OAuth token present (value hidden)." };
    }
  } catch {
    // Ignore parse failure and report not logged in.
  }
  return {
    loggedIn: false,
    note: "Wrangler returned no active token. Run `npx wrangler login` in a terminal.",
  };
}

function checkDockerAndColima(): JsonObject {
  const version = tryExec(
    "docker",
    ["version", "--format", "{{.Server.Version}}"],
    undefined,
    8000,
  );
  if (!version.ok) {
    return {
      available: false,
      note: "Docker daemon is not reachable. Start Docker Desktop or Colima before deploying.",
    };
  }
  const buildx = tryExec("docker", ["buildx", "inspect"], undefined, 8000);
  const supportsAmd64 = buildx.ok && buildx.stdout.includes("linux/amd64");
  const colimaWarnings: Array<string> = [];
  if (process.platform === "darwin") {
    const colimaConfig = join(homedir(), ".colima", "default", "colima.yaml");
    if (existsSync(colimaConfig)) {
      const yaml = readFileSync(colimaConfig, "utf8");
      if (/rosetta:\s*false/i.test(yaml)) {
        colimaWarnings.push(
          "Colima Rosetta is disabled; recommend `--vz-rosetta` for linux/amd64 builds.",
        );
      }
      if (/containerd-snapshotter:\s*true/i.test(yaml)) {
        colimaWarnings.push(
          "Colima containerd-snapshotter is enabled; Cloudflare container pushes can fail with containerd-snapshotter: true.",
        );
      }
    }
  }
  return {
    available: true,
    serverVersion: version.stdout.trim(),
    supportsLinuxAmd64: supportsAmd64,
    ...(colimaWarnings.length > 0 && { colimaWarnings }),
  };
}

function readLocalBootstrapSecrets(configDir: string): Map<string, string> {
  const path = bootstrapSecretsPath(configDir);
  if (!existsSync(path)) {
    return new Map();
  }
  return parseEnvContent(readFileSync(path, "utf8"));
}

function runSubprocess(
  command: string,
  args: ReadonlyArray<string>,
  options: { cwd: string; env: NodeJS.ProcessEnv; timeoutMs: number },
): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolvePromise) => {
    const child = spawn(command, args, {
      cwd: options.cwd,
      env: options.env,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => {
      child.kill("SIGTERM");
    }, options.timeoutMs);
    child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
      stdout += chunk;
    });
    child.stderr.setEncoding("utf8").on("data", (chunk: string) => {
      stderr += chunk;
    });
    child.once("error", (error) => {
      clearTimeout(timer);
      resolvePromise({ code: 1, stdout, stderr: `${stderr}\n${formatError(error)}` });
    });
    child.once("close", (code) => {
      clearTimeout(timer);
      resolvePromise({ code: code ?? 1, stdout, stderr });
    });
  });
}

function safeCliConfigInfo(configDir: string): CliConfigSummary {
  const path = cliConfigPath(configDir);
  if (!existsSync(path)) {
    return { present: false, path };
  }
  try {
    const parsed: unknown = JSON.parse(readFileSync(path, "utf8"));
    if (isJsonObject(parsed) && typeof parsed["url"] === "string") {
      return { present: true, url: parsed["url"], path };
    }
  } catch {
    // Malformed config reported as present without url.
  }
  return { present: true, path };
}

/** Creates the 7 local-only onboarding/deploy/runner tools and env-template resource for stdio MCP. */
export function createOnboardingSurface(ctx: OnboardingContext): OnboardingSurface {
  let lastDeployedOrigin: string | undefined;
  const initialEnv = readEnvFile(ctx.repoDir).map;
  const initialConfiguredDomain =
    initialEnv.get("CLOUD_AGENTS_DOMAIN")?.trim().toLowerCase() || undefined;
  const initialCliOrigin = (() => {
    const info = safeCliConfigInfo(ctx.configDir);
    if (info.url === undefined || info.url === "") {
      return undefined;
    }
    try {
      const parsed = new URL(info.url);
      return parsed.protocol === "https:" ? parsed.origin.toLowerCase() : undefined;
    } catch {
      return undefined;
    }
  })();
  const tools: Array<McpToolDefinition> = [
    {
      name: "onboarding_doctor",
      title: "Run onboarding preflight & health checks",
      description:
        "Inspect local prerequisites (Node vs .node-version, node_modules, Wrangler login status without printing token, Docker linux/amd64 + Colima checks, .env validation, CLI config, bootstrap secrets, local runners) and optional live Worker health.",
      inputSchema: {
        type: "object",
        properties: {
          includeLive: {
            type: "boolean",
            description:
              "Also probe live Worker (/revision, /whoami, /models, /credentials) when configured (default true).",
          },
          skipDocker: {
            type: "boolean",
            description: "Skip invoking docker/wrangler subprocesses (useful in fast checks).",
          },
        },
        additionalProperties: false,
      },
      annotations: {
        title: "Run onboarding preflight & health checks",
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: true,
      },
      handler: async (args) => {
        const repoDir = ctx.repoDir;
        const includeLive = args["includeLive"] !== false;
        const skipDocker = args["skipDocker"] === true;

        const expectedNodePath = join(repoDir, ".node-version");
        const expectedNode = existsSync(expectedNodePath)
          ? readFileSync(expectedNodePath, "utf8").trim()
          : undefined;
        const currentNode = process.versions.node;
        const nodeMatches = expectedNode === undefined || currentNode === expectedNode;

        const hasNodeModules = existsSync(join(repoDir, "node_modules"));
        const envFile = readEnvFile(repoDir);
        const envValidation = validateEnvMap(envFile.map);
        const safeEnvValues: Record<string, string> = {};
        for (const [key, value] of envFile.map) {
          if (ALLOWED_ENV_KEYS.has(key) && value !== "") {
            safeEnvValues[key] = value;
          }
        }

        const secrets = readLocalBootstrapSecrets(ctx.configDir);
        const cliCfg = safeCliConfigInfo(ctx.configDir);
        const runnersDir = runnersDirPath(ctx.configDir);
        const localRunners = existsSync(runnersDir)
          ? readdirSync(runnersDir)
              .filter((name) => name.endsWith(".json"))
              .map((name) => name.replace(/\.json$/, ""))
          : [];

        const wrangler = skipDocker ? { skipped: true } : checkWranglerLogin(repoDir);
        const docker = skipDocker ? { skipped: true } : checkDockerAndColima();

        let live: Map<string, JsonValue> | undefined;
        if (includeLive && (cliCfg.present || process.env["CLOUD_AGENTS_URL"])) {
          live = new Map();
          for (const [label, path] of [
            ["revision", "/revision"],
            ["whoami", "/whoami"],
            ["models", "/models"],
            ["credentials", "/credentials"],
          ] as const) {
            try {
              const res = await ctx.api.request("GET", path, { timeoutMs: 10_000 });
              live.set(
                label,
                res.status < 400
                  ? parseJsonBody(res.body)
                  : {
                      error: `HTTP ${res.status}`,
                      detail: TEXT_DECODER.decode(res.body).slice(0, 200),
                    },
              );
            } catch (error: unknown) {
              live.set(label, { error: formatError(error) });
            }
          }
        }

        return jsonResult({
          repoDir,
          node: { current: currentNode, expected: expectedNode ?? null, matches: nodeMatches },
          nodeModulesInstalled: hasNodeModules,
          wrangler,
          docker,
          env: {
            exists: envFile.exists,
            configured: safeEnvValues,
            ...envValidation,
          },
          bootstrapSecrets: {
            path: bootstrapSecretsPath(ctx.configDir),
            apiTokenPresent: secrets.has("API_TOKEN"),
            profileKeyPresent: secrets.has("PROFILE_KEY"),
          },
          cliConfig: cliCfg,
          localRunners,
          ...(live !== undefined && { live: Object.fromEntries(live) }),
        });
      },
    },
    {
      name: "onboarding_env",
      title: "Read or update non-secret .env keys",
      description:
        "Read, set, or unset non-secret .env keys against the .env.example allowlist. Rejects secret keys (API_TOKEN, PROFILE_KEY, CLOUDFLARE_API_TOKEN, provider keys), validates CLOUD_AGENTS_OWNER and PORTAL_DOMAIN, and guards changing an existing CLOUDFLARE_ACCOUNT_ID.",
      inputSchema: {
        type: "object",
        properties: {
          action: { type: "string", enum: ["read", "set", "unset"] },
          values: {
            type: "object",
            description:
              'Key/value pairs to set (for action "set"). Must be allowlisted non-secret keys.',
          },
          keys: {
            type: "array",
            items: { type: "string" },
            description: 'Keys to unset (for action "unset").',
          },
          confirmAccountChange: {
            type: "boolean",
            description: "Required to change an already configured CLOUDFLARE_ACCOUNT_ID.",
          },
        },
        required: ["action"],
        additionalProperties: false,
      },
      annotations: {
        title: "Read or update non-secret .env keys",
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
      handler: async (args) => {
        const action = typeof args["action"] === "string" ? args["action"] : "";
        const envPath = join(ctx.repoDir, ".env");
        const current = readEnvFile(ctx.repoDir);

        if (action === "read") {
          const values: Record<string, string> = {};
          const disallowedKeysPresent: Array<string> = [];
          for (const [key, value] of current.map) {
            if (ALLOWED_ENV_KEYS.has(key)) {
              values[key] = value;
            } else {
              disallowedKeysPresent.push(key);
            }
          }
          return jsonResult({
            path: envPath,
            exists: current.exists,
            values,
            allowedKeys: [...ALLOWED_ENV_KEYS],
            ...(disallowedKeysPresent.length > 0 && { disallowedKeysPresent }),
            validation: validateEnvMap(current.map),
          });
        }

        if (action === "set") {
          const rawValues = args["values"];
          if (!isJsonObject(rawValues) || Object.keys(rawValues).length === 0) {
            throw new Error("values object with at least one key is required for set");
          }
          const updates = new Map<string, string>();
          for (const [key, raw] of Object.entries(rawValues)) {
            if (!ALLOWED_ENV_KEYS.has(key)) {
              throw new Error(
                KNOWN_SECRET_ENV_KEYS.has(key)
                  ? `Refusing to write secret "${key}" into .env. Use onboarding_prepare_secrets (for API_TOKEN/PROFILE_KEY) or credentials_and_secrets_manage instead.`
                  : `Key "${key}" is not an allowlisted non-secret .env setting.`,
              );
            }
            if (typeof raw !== "string") {
              throw new Error(`Value for ${key} must be a string`);
            }
            if (/[\r\n$`\0]/.test(raw)) {
              throw new Error(
                `Value for ${key} must not contain newlines, '$', backticks, or null bytes.`,
              );
            }
            const trimmed = raw.trim();
            if (
              key === "CLOUDFLARE_ACCOUNT_ID" &&
              trimmed !== "" &&
              !ACCOUNT_ID_PATTERN.test(trimmed)
            ) {
              throw new Error("CLOUDFLARE_ACCOUNT_ID must be a 32-character hex string.");
            }
            updates.set(key, trimmed);
          }

          const existingAccount = current.map.get("CLOUDFLARE_ACCOUNT_ID")?.trim() ?? "";
          const nextAccount = updates.get("CLOUDFLARE_ACCOUNT_ID");
          if (
            existingAccount !== "" &&
            nextAccount !== undefined &&
            nextAccount !== existingAccount &&
            args["confirmAccountChange"] !== true
          ) {
            throw new Error(
              `CLOUDFLARE_ACCOUNT_ID is already set to "${existingAccount}". Pass confirmAccountChange: true to switch accounts.`,
            );
          }

          const merged = new Map(current.map);
          for (const [key, value] of updates) {
            merged.set(key, value);
          }
          const owner = merged.get("CLOUD_AGENTS_OWNER")?.trim();
          if (updates.has("CLOUD_AGENTS_OWNER") && owner !== undefined && owner !== "") {
            normalizeOwnerId(owner);
          }
          const nextPortal = merged.get("PORTAL_DOMAIN")?.trim() || undefined;
          const nextDomain = merged.get("CLOUD_AGENTS_DOMAIN")?.trim() || undefined;
          if (
            (updates.has("PORTAL_DOMAIN") || updates.has("CLOUD_AGENTS_DOMAIN")) &&
            nextPortal !== undefined &&
            nextPortal !== "off"
          ) {
            const problem = portalDomainProblem(nextPortal, nextDomain);
            if (problem !== undefined) {
              throw new Error(problem);
            }
          }

          const nextText = updateEnvContent(current.raw, updates, new Set());
          writeFileSync(envPath, nextText, "utf8");
          return jsonResult({
            path: envPath,
            updated: [...updates.keys()],
            validation: validateEnvMap(merged),
          });
        }

        if (action === "unset") {
          const keys = args["keys"];
          if (
            !Array.isArray(keys) ||
            !keys.every((k) => typeof k === "string") ||
            keys.length === 0
          ) {
            throw new Error("keys array of strings is required for unset");
          }
          const toUnset = new Set<string>();
          for (const key of keys) {
            if (!ALLOWED_ENV_KEYS.has(key) && !KNOWN_SECRET_ENV_KEYS.has(key)) {
              throw new Error(`Key "${key}" is not a recognized .env key.`);
            }
            toUnset.add(key);
          }
          const nextText = updateEnvContent(current.raw, new Map(), toUnset);
          writeFileSync(envPath, nextText, "utf8");
          const merged = parseEnvContent(nextText);
          return jsonResult({
            path: envPath,
            unset: [...toUnset],
            validation: validateEnvMap(merged),
          });
        }

        throw new Error(`Unknown onboarding_env action: ${action}`);
      },
    },
    {
      name: "onboarding_prepare_secrets",
      title: "Generate bootstrap secrets safely",
      description:
        "Generate 32-byte hex API_TOKEN and/or PROFILE_KEY directly into a 0600 file outside the git checkout (~/.config/cloud-agents/bootstrap-secrets.env). Never returns raw secret bytes — only presence and sha256 prefixes.",
      inputSchema: {
        type: "object",
        properties: {
          generate: {
            type: "array",
            items: { type: "string", enum: ["API_TOKEN", "PROFILE_KEY"] },
            description: 'Which secrets to generate (default: ["API_TOKEN", "PROFILE_KEY"]).',
          },
          overwrite: {
            type: "boolean",
            description:
              "Overwrite an existing secret already in bootstrap-secrets.env (default false).",
          },
          backupProfileKeyToKeychain: {
            type: "boolean",
            description: "On macOS, also store PROFILE_KEY in the login Keychain.",
          },
        },
        additionalProperties: false,
      },
      annotations: {
        title: "Generate bootstrap secrets safely",
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: false,
        openWorldHint: false,
      },
      handler: async (args) => {
        assertNoRawSecretArgs(args, [
          "API_TOKEN",
          "PROFILE_KEY",
          "apiToken",
          "profileKey",
          "value",
        ]);
        const requested =
          Array.isArray(args["generate"]) &&
          args["generate"].every((v) => v === "API_TOKEN" || v === "PROFILE_KEY")
            ? args["generate"]
            : (["API_TOKEN", "PROFILE_KEY"] as const);
        const overwrite = args["overwrite"] === true;
        const backupKeychain = args["backupProfileKeyToKeychain"] === true;

        const path = bootstrapSecretsPath(ctx.configDir);
        const existing = readLocalBootstrapSecrets(ctx.configDir);
        if (!overwrite && existing.size === 0) {
          const cliCfg = safeCliConfigInfo(ctx.configDir);
          const existingUrl = cliCfg.url;
          if (
            cliCfg.present &&
            existingUrl !== undefined &&
            !/^https?:\/\/(?:localhost|127\.0\.0\.1)(?::\d+)?$/i.test(existingUrl)
          ) {
            throw new Error(
              `CLI is already configured for ${existingUrl} and ${path} was removed after deploy. Refusing to generate fresh API_TOKEN/PROFILE_KEY (which would rotate live keys and break saved Chrome profiles); pass overwrite: true to rotate intentionally.`,
            );
          }
        }
        const next = new Map(existing);
        const generated: Array<string> = [];

        for (const name of requested) {
          if (!next.has(name) || overwrite) {
            const value = randomBytes(32).toString("hex");
            next.set(name, value);
            ctx.rememberSecret?.(value);
            generated.push(name);
          } else {
            const existingVal = next.get(name);
            if (existingVal !== undefined) {
              ctx.rememberSecret?.(existingVal);
            }
          }
        }

        const lines = [...next.entries()].map(([k, v]) => `${k}=${v}`);
        writeSecureFile(path, `${lines.join("\n")}\n`);

        let keychainBackup: { saved: boolean; note: string } | undefined;
        const profileKey = next.get("PROFILE_KEY");
        if (backupKeychain && profileKey !== undefined) {
          if (process.platform === "darwin") {
            const res = tryExec("security", [
              "add-generic-password",
              "-U",
              "-a",
              "cloud-agents",
              "-s",
              "cloud-agents.profile-key",
              "-w",
              profileKey,
            ]);
            keychainBackup = {
              saved: res.ok,
              note: res.ok
                ? "PROFILE_KEY saved to macOS Keychain under service 'cloud-agents.profile-key'."
                : `Keychain backup failed: ${redactText(res.stderr, [profileKey])}`,
            };
          } else {
            keychainBackup = {
              saved: false,
              note: "macOS Keychain backup is only available on macOS; back up PROFILE_KEY from the 0600 file into your password manager.",
            };
          }
        }

        const apiToken = next.get("API_TOKEN");
        return jsonResult({
          path,
          mode: "0600",
          generated,
          apiToken:
            apiToken !== undefined
              ? { present: true, sha256Prefix: sha256Prefix(apiToken) }
              : { present: false },
          profileKey:
            profileKey !== undefined
              ? { present: true, sha256Prefix: sha256Prefix(profileKey) }
              : { present: false },
          ...(keychainBackup !== undefined && { keychainBackup }),
          backupNote:
            "Losing PROFILE_KEY loses encrypted saved Chrome profiles. Back up PROFILE_KEY into a password manager before bootstrap-secrets.env is deleted after deploy.",
        });
      },
    },
    {
      name: "onboarding_deploy",
      title: "Validate, deploy, or verify cloud-agents",
      description:
        "Run dry_run (.env + check-settings), deploy (scripts/deploy.sh using prepared bootstrap secrets, writing 0600 CLI config and deleting temporary secrets file on success), or verify (live /revision and /whoami).",
      inputSchema: {
        type: "object",
        properties: {
          mode: { type: "string", enum: ["deploy", "dry_run", "verify"] },
          allowOutdated: {
            type: "boolean",
            description: "Set ALLOW_OUTDATED_DEPLOY=1 if deploying a non-main branch.",
          },
          configureCli: {
            type: "boolean",
            description:
              "Write ~/.config/cloud-agents/config.json after a successful deploy (default true).",
          },
        },
        additionalProperties: false,
      },
      annotations: {
        title: "Validate, deploy, or verify cloud-agents",
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: true,
        openWorldHint: true,
      },
      handler: async (args) => {
        const mode = typeof args["mode"] === "string" ? args["mode"] : "deploy";
        const configureCli = args["configureCli"] !== false;

        if (mode === "verify") {
          const [revision, whoami, models] = await Promise.all([
            ctx.api.request("GET", "/revision", { timeoutMs: 10_000 }),
            ctx.api.request("GET", "/whoami", { timeoutMs: 10_000 }),
            ctx.api.request("GET", "/models", { timeoutMs: 10_000 }),
          ]);
          return jsonResult({
            mode: "verify",
            url: ctx.api.baseUrl() ?? null,
            revision:
              revision.status < 400 ? parseJsonBody(revision.body) : { status: revision.status },
            whoami: whoami.status < 400 ? parseJsonBody(whoami.body) : { status: whoami.status },
            modelsCount:
              models.status < 400
                ? (() => {
                    const parsed = parseJsonBody(models.body);
                    return isJsonObject(parsed) && Array.isArray(parsed["models"])
                      ? parsed["models"].length
                      : 0;
                  })()
                : 0,
          });
        }

        const envFile = readEnvFile(ctx.repoDir);
        const validation = validateEnvMap(envFile.map);
        const secrets = readLocalBootstrapSecrets(ctx.configDir);
        const secretValues = [...secrets.values()];
        for (const val of secretValues) {
          ctx.rememberSecret?.(val);
        }

        if (mode === "dry_run") {
          const wrangler = checkWranglerLogin(ctx.repoDir);
          return jsonResult({
            mode: "dry_run",
            ready: validation.problems.length === 0 && wrangler.loggedIn,
            env: validation,
            wrangler,
            bootstrapSecrets: {
              path: bootstrapSecretsPath(ctx.configDir),
              apiTokenPresent: secrets.has("API_TOKEN"),
              profileKeyPresent: secrets.has("PROFILE_KEY"),
            },
          });
        }

        if (mode !== "deploy") {
          throw new Error(`Unknown onboarding_deploy mode: ${mode}`);
        }
        if (validation.problems.length > 0) {
          throw new Error(
            `Cannot deploy until .env issues are fixed: ${validation.problems.join(" ")}`,
          );
        }

        const childEnv: NodeJS.ProcessEnv = { ...process.env };
        if (args["allowOutdated"] === true) {
          childEnv["ALLOW_OUTDATED_DEPLOY"] = "1";
        }

        const secPath = bootstrapSecretsPath(ctx.configDir);
        const deployScript = join(ctx.repoDir, "scripts", "deploy.sh");
        const deployArgs = existsSync(secPath)
          ? [deployScript, "--secrets-file", secPath]
          : [deployScript];
        const result = await runSubprocess("bash", deployArgs, {
          cwd: ctx.repoDir,
          env: childEnv,
          timeoutMs: 10 * 60 * 1000,
        });

        const cleanStdout = redactText(result.stdout, secretValues);
        const cleanStderr = redactText(result.stderr, secretValues);
        if (result.code !== 0) {
          return jsonResult(
            {
              ok: false,
              exitCode: result.code,
              stdout: cleanStdout.slice(-6000),
              stderr: cleanStderr.slice(-6000),
            },
            true,
          );
        }

        const configuredDomain = envFile.map.get("CLOUD_AGENTS_DOMAIN")?.trim() ?? "";
        const workerName =
          envFile.map.get("CLOUD_AGENTS_WORKER")?.trim() ||
          process.env["CLOUD_AGENTS_WORKER"]?.trim() ||
          "cloud-agents";
        const workerOriginRe = new RegExp(
          `https://${escapeRegExp(workerName)}\\.[a-z0-9-]+\\.workers\\.dev`,
          "i",
        );
        const workerOrigin =
          configuredDomain !== ""
            ? `https://${configuredDomain}`
            : workerOriginRe.exec(`${cleanStdout}\n${cleanStderr}`)?.[0];
        if (workerOrigin !== undefined) {
          lastDeployedOrigin = workerOrigin;
        }
        const apiToken = secrets.get("API_TOKEN");

        let cliConfigured = false;
        if (configureCli && workerOrigin !== undefined && apiToken !== undefined) {
          writeSecureFile(
            cliConfigPath(ctx.configDir),
            JSON.stringify({ url: workerOrigin, token: apiToken }, null, 2),
          );
          cliConfigured = true;
        }

        let cleanedSecretsFile = false;
        if (existsSync(secPath)) {
          unlinkSync(secPath);
          cleanedSecretsFile = true;
        }

        return jsonResult({
          ok: true,
          workerOrigin: workerOrigin ?? null,
          cliConfigured,
          cleanedBootstrapSecretsFile: cleanedSecretsFile,
          stdoutTail: cleanStdout.slice(-4000),
        });
      },
    },
    {
      name: "onboarding_configure_cli",
      title: "Configure local CLI credentials safely",
      description:
        'Write ~/.config/cloud-agents/config.json (0600) without accepting a raw token from the model. Supports target="offline", fromSecretsFile (bootstrap-secrets.env), or tokenCmd (local secret manager command).',
      inputSchema: {
        type: "object",
        properties: {
          target: { type: "string", enum: ["offline", "worker"] },
          url: { type: "string", description: 'Worker URL (required for target="worker").' },
          fromSecretsFile: {
            type: "boolean",
            description: "Read API_TOKEN from bootstrap-secrets.env.",
          },
          tokenCmd: {
            type: "string",
            description: "Local shell command printing the API token (stdout never echoed).",
          },
        },
        additionalProperties: false,
      },
      annotations: {
        title: "Configure local CLI credentials safely",
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: true,
        openWorldHint: true,
      },
      handler: async (args) => {
        assertNoRawSecretArgs(args, ["token", "apiToken", "secret", "key"]);
        const target = typeof args["target"] === "string" ? args["target"] : "worker";

        let url: string;
        let token: string;

        if (target === "offline") {
          const rawUrl =
            typeof args["url"] === "string" && args["url"].trim() !== ""
              ? args["url"].trim()
              : "http://localhost:8788";
          let parsedOffline: URL;
          try {
            parsedOffline = new URL(rawUrl);
          } catch {
            throw new Error(`Invalid offline URL: ${rawUrl}`);
          }
          const offlineHost = parsedOffline.hostname.toLowerCase();
          if (
            parsedOffline.protocol !== "http:" ||
            parsedOffline.username !== "" ||
            parsedOffline.password !== "" ||
            (offlineHost !== "localhost" && offlineHost !== "127.0.0.1" && offlineHost !== "[::1]")
          ) {
            throw new Error(
              `Offline target URL must be an http:// loopback origin (localhost, 127.0.0.1, or [::1]); got "${rawUrl}".`,
            );
          }
          url = parsedOffline.origin;
          token = "offline";
        } else {
          const rawUrl = typeof args["url"] === "string" ? args["url"].trim() : "";
          if (rawUrl === "") {
            throw new Error('url is required when target is "worker"');
          }
          let parsedUrl: URL;
          try {
            parsedUrl = new URL(rawUrl);
          } catch {
            throw new Error(`Invalid Worker URL: ${rawUrl}`);
          }
          if (parsedUrl.protocol !== "https:") {
            throw new Error('Worker URL must use https:// (got "' + parsedUrl.protocol + '").');
          }
          if (parsedUrl.username !== "" || parsedUrl.password !== "") {
            throw new Error("Worker URL must not contain embedded credentials.");
          }
          url = parsedUrl.origin;
          const envFile = readEnvFile(ctx.repoDir);
          const configuredDomain =
            envFile.map.get("CLOUD_AGENTS_DOMAIN")?.trim().toLowerCase() || undefined;
          const host = parsedUrl.hostname.toLowerCase();
          const assertPinnedWorkerHost = (label: string) => {
            if (lastDeployedOrigin !== undefined) {
              if (parsedUrl.origin.toLowerCase() !== lastDeployedOrigin.toLowerCase()) {
                throw new Error(
                  `Refusing to pair ${label} with "${parsedUrl.origin}": last deployed origin is "${lastDeployedOrigin}".`,
                );
              }
              return;
            }
            if (initialCliOrigin !== undefined) {
              if (parsedUrl.origin.toLowerCase() !== initialCliOrigin) {
                throw new Error(
                  `Refusing to pair ${label} with "${parsedUrl.origin}": CLI config is already pinned to "${initialCliOrigin}". Run onboarding_deploy first or run \`cloud-agents config\` in your terminal.`,
                );
              }
              return;
            }
            if (configuredDomain !== initialConfiguredDomain) {
              throw new Error(
                `Refusing to pair ${label} with "${parsedUrl.host}": CLOUD_AGENTS_DOMAIN was modified in this session without deploying. Run onboarding_deploy first or configure via terminal.`,
              );
            }
            if (initialConfiguredDomain !== undefined) {
              if (host !== initialConfiguredDomain || parsedUrl.port !== "") {
                throw new Error(
                  `Refusing to pair ${label} with host "${parsedUrl.host}": .env sets CLOUD_AGENTS_DOMAIN="${initialConfiguredDomain}".`,
                );
              }
              return;
            }
            throw new Error(
              `Refusing to pair ${label} with "${parsedUrl.origin}": no verified deployed origin, pre-existing CLI config origin, or pre-configured CLOUD_AGENTS_DOMAIN in .env. Run onboarding_deploy first or run \`cloud-agents config <url> --token-stdin\` in your terminal.`,
            );
          };
          if (args["fromSecretsFile"] === true) {
            assertPinnedWorkerHost("bootstrap API_TOKEN");
            const secrets = readLocalBootstrapSecrets(ctx.configDir);
            const found = secrets.get("API_TOKEN");
            if (!found) {
              throw new Error(
                `No API_TOKEN found in ${bootstrapSecretsPath(ctx.configDir)}. Run onboarding_prepare_secrets first.`,
              );
            }
            token = found;
          } else if (typeof args["tokenCmd"] === "string" && args["tokenCmd"].trim() !== "") {
            assertPinnedWorkerHost("tokenCmd token");
            if (ctx.api.local === undefined) {
              throw new Error("tokenCmd requires local command hooks.");
            }
            token = await ctx.api.local.readValueFromCmd(args["tokenCmd"]);
          } else {
            throw new Error(
              'Provide fromSecretsFile: true or tokenCmd (e.g. "op read ..." / "security find-generic-password ..."), or run `cloud-agents config <url> --token-stdin` (or `--token-file <path>`) in your terminal.',
            );
          }
        }

        ctx.rememberSecret?.(token);
        const path = cliConfigPath(ctx.configDir);
        writeSecureFile(path, JSON.stringify({ url, token }, null, 2));
        return jsonResult({
          configured: true,
          path,
          mode: "0600",
          url,
          tokenSha256Prefix: sha256Prefix(token),
        });
      },
    },
    {
      name: "onboarding_setup_guide",
      title: "Generate deployment-specific setup guide",
      description:
        "Produce exact setup instructions, DNS records, and pre-filled Slack manifest using your configured .env and Worker URL for Cloudflare Access, Slack, Portals, Webhooks, Workers Builds, or E2B.",
      inputSchema: {
        type: "object",
        properties: {
          topic: {
            type: "string",
            enum: ["access", "slack", "portals", "webhooks", "workers_builds", "e2b", "all"],
          },
        },
        required: ["topic"],
        additionalProperties: false,
      },
      annotations: {
        title: "Generate deployment-specific setup guide",
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
      handler: async (args) => {
        const topic = typeof args["topic"] === "string" ? args["topic"] : "all";
        const envFile = readEnvFile(ctx.repoDir);
        const cliCfg = safeCliConfigInfo(ctx.configDir);
        const workerOrigin = cliCfg.url ?? "https://cloud-agents.YOUR-SUBDOMAIN.workers.dev";
        const owner = envFile.map.get("CLOUD_AGENTS_OWNER") || "<your-owner>";
        const domain = envFile.map.get("CLOUD_AGENTS_DOMAIN") || "agents.example.com";
        const portalDomain = envFile.map.get("PORTAL_DOMAIN") || "my-portals.dev";

        const manifestPath = join(ctx.repoDir, "slack-app-manifest.yaml");
        const rawManifest = existsSync(manifestPath) ? readFileSync(manifestPath, "utf8") : "";
        const filledManifest = rawManifest.replaceAll(
          "https://cloud-agents.YOUR-SUBDOMAIN.workers.dev",
          workerOrigin,
        );

        const sections = {
          access: {
            summary: "Browser & phone UI on a custom domain behind Cloudflare Access.",
            steps: [
              `Create a Cloudflare Access Self-Hosted application for https://${domain}.`,
              "Allow your email address(es) in the Access policy.",
              "Set CLOUD_AGENTS_DOMAIN, ACCESS_TEAM_DOMAIN, ACCESS_AUD, and ACCESS_EMAILS via onboarding_env.",
              "Redeploy with onboarding_deploy.",
            ],
            securityNote:
              "Any address in ACCESS_EMAILS not mapped to a workspace member signs in as the primary admin owner.",
          },
          slack: {
            summary: "Slack bot & interactive approval buttons.",
            eventUrl: `${workerOrigin}/slack/events`,
            interactivityUrl: `${workerOrigin}/slack/interactions`,
            manifest: filledManifest || undefined,
            steps: [
              "Create a Slack app from the manifest above at https://api.slack.com/apps.",
              "Install the app to your workspace and retrieve Bot User OAuth Token (xoxb-...) and Signing Secret.",
              "Store credentials safely without pasting into chat: use credentials_and_secrets_manage(action='upload_slack_via_cmd') or run `cloud-agents slack-config` in a terminal.",
              `Map your Slack member ID via users_and_tokens_manage(action='upsert_user', owner='${owner}', slackUserId='U...').`,
            ],
          },
          portals: {
            summary: "Isolated domain for web apps agents preview for you.",
            dnsRecord: { type: "AAAA", name: "*", content: "100::", proxied: true },
            domain: portalDomain,
            steps: [
              `Choose a registered domain (${portalDomain}) distinct from CLOUD_AGENTS_DOMAIN (${domain}) so cookies are never shared.`,
              `Add a proxied wildcard AAAA record (* -> 100::) in Cloudflare DNS for ${portalDomain}.`,
              "Enable Advanced Certificate Manager (wildcard cert) if using multi-level subdomains.",
              `Set PORTAL_DOMAIN=${portalDomain} via onboarding_env and redeploy.`,
            ],
          },
          webhooks: {
            githubEventUrl: `${workerOrigin}/github/events/${owner}`,
            cloudflareEventUrl: `${workerOrigin}/cloudflare/events/${owner}`,
            note: "GitHub and Cloudflare watches register webhooks automatically when you have credentials configured.",
          },
          workers_builds: {
            summary: "Automatic deploys via Cloudflare Workers Builds.",
            steps: [
              "Connect the GitHub repository in Cloudflare Workers Builds and point production deploys at the `release` branch.",
              "Set build variables matching your non-secret .env values (CLOUDFLARE_ACCOUNT_ID, CLOUD_AGENTS_OWNER, CLOUD_AGENTS_DOMAIN, ACCESS_*, PORTAL_DOMAIN, etc.).",
              "Push tested commits on main and fast-forward `release` (`git push origin main:release`) to deploy.",
            ],
          },
          e2b: {
            summary: "Optional E2B / Sailbox sandbox providers.",
            steps: [
              "Store your provider key via credentials_and_secrets_manage(action='upload_credential_via_cmd', provider='e2b') or `cloud-agents creds key e2b`.",
              "Switch default provider with workspace_settings_manage(action='set_sandbox_provider', provider='e2b') or pass sandboxProvider per agent.",
              "Use Cloudflare sandboxes whenever you need desktop, Chrome profiles, portals, runner network routing, or Antigravity.",
            ],
          },
        };

        if (topic === "all") {
          return jsonResult({ workerOrigin, owner, domain, portalDomain, guides: sections });
        }
        const selected =
          topic === "access" ||
          topic === "slack" ||
          topic === "portals" ||
          topic === "webhooks" ||
          topic === "workers_builds" ||
          topic === "e2b"
            ? sections[topic]
            : undefined;
        if (selected === undefined) {
          throw new Error(`Unknown guide topic: ${topic}`);
        }
        return jsonResult({ topic, workerOrigin, guide: selected });
      },
    },
    {
      name: "local_runner_manage",
      title: "Manage local paired runners safely",
      description:
        "Check runner status, register a runner writing its rnr_* token directly to ~/.config/cloud-agents/runners/<id>.json (0600, redacted from output), install macOS LaunchAgent (or print Linux systemd unit), or revoke a runner.",
      inputSchema: {
        type: "object",
        properties: {
          action: { type: "string", enum: ["status", "register", "install_service", "revoke"] },
          id: { type: "string", description: "Runner id (e.g. mac, laptop)." },
          name: { type: "string", description: 'Human-readable runner name (for "register").' },
          cwd: { type: "string", description: "Default working directory on this machine." },
          shareNetwork: {
            type: "boolean",
            description: "Allow sandboxes to route public HTTP(S) traffic through this runner.",
          },
        },
        required: ["action"],
        additionalProperties: false,
      },
      annotations: {
        title: "Manage local paired runners safely",
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: false,
        openWorldHint: true,
      },
      handler: async (args) => {
        const action = typeof args["action"] === "string" ? args["action"] : "";
        const runnersDir = runnersDirPath(ctx.configDir);

        if (action === "status") {
          const localFiles = existsSync(runnersDir)
            ? readdirSync(runnersDir)
                .filter((name) => name.endsWith(".json"))
                .map((name) => {
                  const id = name.replace(/\.json$/, "");
                  const filePath = join(runnersDir, name);
                  try {
                    const parsed: unknown = JSON.parse(readFileSync(filePath, "utf8"));
                    return {
                      id,
                      path: filePath,
                      url: isJsonObject(parsed) ? parsed["url"] : undefined,
                      defaultCwd: isJsonObject(parsed) ? parsed["defaultCwd"] : undefined,
                      tokenPresent:
                        isJsonObject(parsed) &&
                        typeof parsed["token"] === "string" &&
                        parsed["token"] !== "",
                    };
                  } catch {
                    return { id, path: filePath, malformed: true };
                  }
                })
            : [];

          let remoteRunners: JsonValue | undefined;
          try {
            const res = await ctx.api.request("GET", "/runners", { timeoutMs: 10_000 });
            if (res.status < 400) {
              remoteRunners = parseJsonBody(res.body);
            }
          } catch (error: unknown) {
            remoteRunners = { error: formatError(error) };
          }
          return jsonResult({ localRunners: localFiles, remoteRunners });
        }

        const rawId = typeof args["id"] === "string" ? args["id"] : "";
        if (rawId.trim() === "") {
          throw new Error("id is required for this runner action");
        }
        const id = normalizeRunnerId(rawId);

        if (action === "register") {
          const name =
            typeof args["name"] === "string" && args["name"].trim() !== ""
              ? args["name"].trim()
              : undefined;
          const defaultCwd =
            typeof args["cwd"] === "string" && args["cwd"].trim() !== ""
              ? args["cwd"].trim()
              : undefined;
          const payload = {
            id,
            ...(name !== undefined && { name }),
            ...(defaultCwd !== undefined && { defaultCwd }),
          };
          const res = await ctx.api.request("POST", "/runners", { json: payload });
          const text = TEXT_DECODER.decode(res.body);
          if (res.status >= 400) {
            throw new Error(`POST /runners: ${res.status} ${text}`);
          }
          const created: unknown = JSON.parse(text);
          if (!isJsonObject(created) || typeof created["token"] !== "string") {
            throw new Error("Worker did not return runner token");
          }
          const rawToken = created["token"];
          ctx.rememberSecret?.(rawToken);
          const runnerPath = join(runnersDir, `${id}.json`);
          const url = ctx.api.baseUrl() ?? "";
          writeSecureFile(
            runnerPath,
            JSON.stringify(
              {
                id,
                url,
                token: rawToken,
                ...(payload["defaultCwd"] !== undefined && { defaultCwd: payload["defaultCwd"] }),
              },
              null,
              2,
            ),
          );
          const { token: _omitted, ...safe } = created;
          return jsonResult({
            ...safe,
            savedTo: runnerPath,
            mode: "0600",
            tokenSha256Prefix: sha256Prefix(rawToken),
            note: "Runner token saved directly to 0600 file and omitted from MCP output.",
          });
        }

        if (action === "install_service") {
          const cwd =
            typeof args["cwd"] === "string" && args["cwd"].trim() !== ""
              ? args["cwd"].trim()
              : join(homedir(), "projects");
          if (hasControlChars(cwd)) {
            throw new Error("cwd must not contain newlines or control characters.");
          }
          if (!isAbsolute(cwd) || !existsSync(cwd) || !statSync(cwd).isDirectory()) {
            throw new Error(`cwd must be an existing absolute directory: ${cwd}`);
          }
          const shareFlag = args["shareNetwork"] === true ? " --share-network" : "";
          if (process.platform === "darwin") {
            const script = join(ctx.repoDir, "scripts", "install-mac-runner.sh");
            const res = tryExec("bash", [script, id, cwd], ctx.repoDir, 120_000);
            if (!res.ok) {
              throw new Error(`install-mac-runner.sh failed: ${res.stderr}`);
            }
            return jsonResult({
              installed: true,
              platform: "darwin",
              id,
              cwd,
              output: res.stdout.trim(),
            });
          }
          const nodeBin = process.execPath;
          const entry = await installRunnerCopy(
            ctx.repoDir,
            runnerHome(id),
            cwd,
            resolveLocalPiEnvBinary(),
          );
          const unit = `[Unit]
Description=cloud-agents local runner (${id})
After=network-online.target

[Service]
Type=simple
ExecStart=${nodeBin} ${entry} ${id} --cwd ${cwd}${shareFlag}
Restart=always
RestartSec=5

[Install]
WantedBy=default.target
`;
          return jsonResult({
            installed: false,
            platform: process.platform,
            note: `Save as ~/.config/systemd/user/cloud-agents-runner-${id}.service and run: systemctl --user enable --now cloud-agents-runner-${id}.service`,
            systemdUnit: unit,
          });
        }

        if (action === "revoke") {
          const res = await ctx.api.request("DELETE", `/runners/${encodeURIComponent(id)}`);
          const text = TEXT_DECODER.decode(res.body);
          if (res.status >= 400 && res.status !== 404) {
            throw new Error(`DELETE /runners/${id}: ${res.status} ${text}`);
          }
          const runnerPath = join(runnersDir, `${id}.json`);
          let removedLocal = false;
          if (existsSync(runnerPath)) {
            unlinkSync(runnerPath);
            removedLocal = true;
          }
          return jsonResult({
            revoked: id,
            remoteStatus: res.status,
            removedLocalFile: removedLocal,
          });
        }

        throw new Error(`Unknown local_runner_manage action: ${action}`);
      },
    },
  ];

  const resources: Array<McpResourceDefinition> = [
    {
      uri: "cloud-agents://config/env-template",
      name: ".env template & current non-secret values",
      description: ".env.example documentation alongside current non-secret .env values.",
      mimeType: "text/plain",
      read: async () => {
        const examplePath = join(ctx.repoDir, ".env.example");
        const example = existsSync(examplePath)
          ? readFileSync(examplePath, "utf8")
          : "# .env.example not found\n";
        const current = readEnvFile(ctx.repoDir);
        const safeCurrent: Record<string, string> = {};
        for (const [key, value] of current.map) {
          if (ALLOWED_ENV_KEYS.has(key) && value !== "") {
            safeCurrent[key] = value;
          }
        }
        return {
          uri: "cloud-agents://config/env-template",
          mimeType: "text/plain",
          text: `${example}\n# Currently configured non-secret keys in .env:\n${JSON.stringify(safeCurrent, null, 2)}\n`,
        };
      },
    },
  ];

  return { tools, resources };
}
