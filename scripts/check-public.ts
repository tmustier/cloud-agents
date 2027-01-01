import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

const BINARY_EXTENSIONS = new Set([
  ".png",
  ".jpg",
  ".jpeg",
  ".gif",
  ".webp",
  ".ico",
  ".mp4",
  ".webm",
  ".mov",
  ".woff",
  ".woff2",
  ".ttf",
  ".otf",
  ".pdf",
  ".zip",
  ".docx",
  ".xlsx",
  ".gz",
  ".tar",
  ".tgz",
  ".wasm",
  ".bin",
]);

const MAX_TEXT_BYTES = 2 * 1024 * 1024;

const ALLOWED_TRACKED_DOTFILES = new Set([
  ".env.example",
  ".dev.vars.example",
  ".dev.vars.offline",
]);

const FORBIDDEN_PATH_PATTERNS: ReadonlyArray<{ rule: string; pattern: RegExp }> = [
  { rule: "tracked-env", pattern: /(?:^|\/)\.env(?:\..+)?$/i },
  { rule: "tracked-dev-vars", pattern: /(?:^|\/)\.dev\.vars(?:\..+)?$/i },
  { rule: "tracked-private-key", pattern: /\.(?:pem|key|p12|pfx)$/i },
  { rule: "tracked-bootstrap-secrets", pattern: /(?:^|\/)bootstrap-secrets\./i },
  { rule: "tracked-commit-map", pattern: /(?:^|\/)public-commit-map\.txt$/i },
];

type SecretRule = {
  rule: string;
  pattern: RegExp;
  isSynthetic?: (match: string) => boolean;
};

const SYNTHETIC_TOKEN_RE =
  /^(?:ghp|gho|ghs|sk-ant-api03|sk-proj|xox[baprs]|ca|rnr)[_-](?:1234567890|abcdef|0{8}|a{8}|f{8}|x{8}|test|fake|dummy|example)/i;

const isSyntheticToken = (match: string): boolean => {
  if (SYNTHETIC_TOKEN_RE.test(match)) {
    return true;
  }
  const body = match.replace(/^[a-z0-9-]+_/i, "");
  return new Set(body.toLowerCase()).size <= 4;
};

const SECRET_RULES: ReadonlyArray<SecretRule> = [
  {
    rule: "github-token",
    pattern: /\b(?:ghp|gho|ghs)_[A-Za-z0-9]{20,}\b/g,
    isSynthetic: isSyntheticToken,
  },
  {
    rule: "github-pat",
    pattern: /\bgithub_pat_[A-Za-z0-9_]{20,}\b/g,
    isSynthetic: isSyntheticToken,
  },
  {
    rule: "anthropic-key",
    pattern: /\bsk-ant-[A-Za-z0-9_-]{20,}\b/g,
    isSynthetic: isSyntheticToken,
  },
  {
    rule: "openai-key",
    pattern: /\bsk-proj-[A-Za-z0-9_-]{20,}\b/g,
    isSynthetic: isSyntheticToken,
  },
  {
    rule: "openrouter-key",
    pattern: /\bsk-or-v1-[0-9a-f]{32,}\b/gi,
    isSynthetic: isSyntheticToken,
  },
  {
    rule: "aws-access-key",
    pattern: /\bAKIA[0-9A-Z]{16}\b/g,
    isSynthetic: (m) => m === "AKIAIOSFODNN7EXAMPLE" || new Set(m.slice(4)).size <= 4,
  },
  {
    rule: "slack-token",
    pattern: /\bxox[baprs]-[0-9]{10,}-[0-9A-Za-z-]{10,}\b/g,
    isSynthetic: isSyntheticToken,
  },
  {
    rule: "stripe-live-key",
    pattern: /\bsk_live_[0-9A-Za-z]{16,}\b/g,
  },
  {
    rule: "private-key-block",
    pattern: /-----BEGIN (?:RSA |EC |DSA |OPENSSH |PGP )?PRIVATE KEY-----/g,
  },
  {
    rule: "cloud-agents-token",
    pattern: /\b(?:ca|rnr)_[0-9a-f]{48}\b/gi,
    isSynthetic: isSyntheticToken,
  },
];

export type PublicCheckIssue = {
  path: string;
  rule: string;
  line?: number;
  snippet?: string;
};

export type DenylistEntry = {
  rule: string;
  pattern: RegExp;
};

export function isForbiddenTrackedPath(path: string): string | undefined {
  const base = path.split("/").at(-1) ?? path;
  if (ALLOWED_TRACKED_DOTFILES.has(base)) {
    return undefined;
  }
  for (const { rule, pattern } of FORBIDDEN_PATH_PATTERNS) {
    if (pattern.test(path)) {
      return rule;
    }
  }
  return undefined;
}

export function parseDenylist(content: string): Array<DenylistEntry> {
  const entries: Array<DenylistEntry> = [];
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (line === "" || line.startsWith("#")) {
      continue;
    }
    if (line.startsWith("/") && line.lastIndexOf("/") > 0) {
      const lastSlash = line.lastIndexOf("/");
      const source = line.slice(1, lastSlash);
      const flags = line.slice(lastSlash + 1);
      const safeFlags = flags.includes("g") ? flags : `${flags}g`;
      entries.push({ rule: `denylist:${source}`, pattern: new RegExp(source, safeFlags) });
    } else {
      const escaped = line.replaceAll(/[.*+?^${}()|[\]\\]/g, String.raw`\$&`);
      entries.push({ rule: "denylist", pattern: new RegExp(escaped, "gi") });
    }
  }
  return entries;
}

const isTestPath = (path: string): boolean =>
  path.startsWith("test/") || path.includes("/test/") || /\.test\.[cm]?[jt]sx?$/.test(path);

export function findSecretMatches(
  path: string,
  content: string,
  denylist: ReadonlyArray<DenylistEntry> = [],
): Array<PublicCheckIssue> {
  const issues: Array<PublicCheckIssue> = [];
  const lines = content.split(/\r?\n/);
  const inTest = isTestPath(path);

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i] ?? "";
    if (line.includes("public-check-allow")) {
      continue;
    }
    for (const { rule, pattern, isSynthetic } of SECRET_RULES) {
      if (inTest && rule === "private-key-block") {
        continue;
      }
      pattern.lastIndex = 0;
      for (const match of line.matchAll(pattern)) {
        const value = match[0];
        if (isSynthetic?.(value) === true) {
          continue;
        }
        issues.push({
          path,
          rule,
          line: i + 1,
          snippet: `${value.slice(0, 12)}…`,
        });
      }
    }
    for (const { rule, pattern } of denylist) {
      pattern.lastIndex = 0;
      if (pattern.test(line)) {
        issues.push({ path, rule, line: i + 1 });
      }
    }
  }
  return issues;
}

function hasBinaryExtension(path: string): boolean {
  const dot = path.lastIndexOf(".");
  return dot >= 0 && BINARY_EXTENSIONS.has(path.slice(dot).toLowerCase());
}

export function scanTrackedFiles(
  rootDir: string,
  trackedPaths: ReadonlyArray<string>,
  denylist: ReadonlyArray<DenylistEntry> = [],
): Array<PublicCheckIssue> {
  const issues: Array<PublicCheckIssue> = [];
  for (const relPath of trackedPaths) {
    const forbidden = isForbiddenTrackedPath(relPath);
    if (forbidden !== undefined) {
      issues.push({ path: relPath, rule: forbidden });
      continue;
    }
    if (hasBinaryExtension(relPath)) {
      continue;
    }
    const fullPath = join(rootDir, relPath);
    if (!existsSync(fullPath)) {
      continue;
    }
    const stat = statSync(fullPath);
    if (!stat.isFile() || stat.size > MAX_TEXT_BYTES) {
      continue;
    }
    const raw = readFileSync(fullPath);
    if (raw.subarray(0, 2048).includes(0)) {
      continue;
    }
    issues.push(...findSecretMatches(relPath, raw.toString("utf8"), denylist));
  }
  return issues;
}

function loadDenylist(rootDir: string): Array<DenylistEntry> {
  const configured = process.env["PUBLIC_LEAK_PATTERNS_FILE"]?.trim();
  const candidates = [
    ...(configured ? [configured] : []),
    join(rootDir, ".git", "public-leak-denylist.txt"),
  ];
  const entries: Array<DenylistEntry> = [];
  for (const path of candidates) {
    if (existsSync(path)) {
      entries.push(...parseDenylist(readFileSync(path, "utf8")));
    }
  }
  return entries;
}

if (import.meta.main) {
  const rootDir = process.cwd();
  const tracked = execFileSync("git", ["ls-files", "-z"], { cwd: rootDir, encoding: "utf8" })
    .split("\0")
    .filter((p) => p !== "");
  const denylist = loadDenylist(rootDir);
  const issues = scanTrackedFiles(rootDir, tracked, denylist);
  if (issues.length > 0) {
    process.stderr.write(
      `check:public failed (${issues.length} issue${issues.length === 1 ? "" : "s"}):\n`,
    );
    for (const issue of issues.slice(0, 50)) {
      const where = issue.line === undefined ? issue.path : `${issue.path}:${issue.line}`;
      const detail = issue.snippet === undefined ? "" : ` (${issue.snippet})`;
      process.stderr.write(`  - [${issue.rule}] ${where}${detail}\n`);
    }
    process.exit(1);
  }
  process.stdout.write(`pass: check:public scanned ${tracked.length} tracked files (0 issues)\n`);
}
