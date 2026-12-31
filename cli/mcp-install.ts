import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import {
  closeSync,
  constants as fsConstants,
  existsSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  realpathSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import type { JsonObject } from "@earendil-works/pi-durable";
import { isJsonObject } from "../src/parse.ts";

export const MCP_CLIENTS = ["claude", "codex", "cursor", "pi", "antigravity"] as const;
export type McpClientName = (typeof MCP_CLIENTS)[number];

export type ClientDetection = {
  client: McpClientName;
  detected: boolean;
  configPath: string;
  reason: string;
};

export type InstallResult = {
  client: McpClientName;
  configPath: string;
  written: boolean;
  dryRun: boolean;
  command: string;
  args: Array<string>;
};

export type InstallOptions = {
  repoDir: string;
  homeDir?: string;
  cwd?: string;
  scope?: "user" | "project";
  dryRun?: boolean;
  readOnly?: boolean;
  noApprovals?: boolean;
};

const SERVER_KEY = "cloud-agents";

export function isMcpClientName(value: string): value is McpClientName {
  return (MCP_CLIENTS as ReadonlyArray<string>).includes(value);
}

export function configPathFor(
  client: McpClientName,
  options: { homeDir?: string; cwd?: string; scope?: "user" | "project" } = {},
): string {
  const home = options.homeDir ?? homedir();
  const cwd = options.cwd ?? process.cwd();
  const scope = options.scope ?? "user";
  switch (client) {
    case "claude":
      return scope === "project" ? join(cwd, ".mcp.json") : join(home, ".claude.json");
    case "codex":
      return join(home, ".codex", "config.toml");
    case "cursor":
      return scope === "project"
        ? join(cwd, ".cursor", "mcp.json")
        : join(home, ".cursor", "mcp.json");
    case "pi":
      return join(home, ".pi", "agent", "mcp.json");
    case "antigravity":
      return join(home, ".gemini", "antigravity", "mcp_config.json");
  }
}

function hasBinary(name: string): boolean {
  try {
    execFileSync("which", [name], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

export function detectClients(
  options: { homeDir?: string; cwd?: string; checkPath?: boolean } = {},
): Array<ClientDetection> {
  const home = options.homeDir ?? homedir();
  const checkPath = options.checkPath ?? true;

  const probes: ReadonlyArray<{
    client: McpClientName;
    dirs: Array<string>;
    bin: string;
  }> = [
    { client: "claude", dirs: [join(home, ".claude"), join(home, ".claude.json")], bin: "claude" },
    { client: "codex", dirs: [join(home, ".codex")], bin: "codex" },
    { client: "cursor", dirs: [join(home, ".cursor")], bin: "cursor" },
    { client: "pi", dirs: [join(home, ".pi")], bin: "pi" },
    { client: "antigravity", dirs: [join(home, ".gemini", "antigravity")], bin: "agy" },
  ];

  return probes.map(({ client, dirs, bin }) => {
    const configPath = configPathFor(client, options);
    const existingDir = dirs.find((dir) => existsSync(dir));
    if (existingDir !== undefined) {
      return { client, detected: true, configPath, reason: `found ${existingDir}` };
    }
    if (checkPath && hasBinary(bin)) {
      return { client, detected: true, configPath, reason: `found ${bin} on PATH` };
    }
    return { client, detected: false, configPath, reason: "not detected" };
  });
}

/** Updates or appends `[mcp_servers.cloud-agents]` in a Codex TOML config without disturbing other sections. */
export function upsertCodexToml(
  existing: string,
  command: string,
  args: ReadonlyArray<string>,
): string {
  const block = [
    `[mcp_servers.${SERVER_KEY}]`,
    `command = ${JSON.stringify(command)}`,
    `args = [${args.map((arg) => JSON.stringify(arg)).join(", ")}]`,
  ].join("\n");

  const sectionRe = /^\[mcp_servers\.cloud-agents\][^\n]*\n(?:(?!\[)[^\n]*\n?)*/m;
  if (sectionRe.test(existing)) {
    const replaced = existing.replace(sectionRe, () => `${block}\n`);
    return replaced.endsWith("\n") ? replaced : `${replaced}\n`;
  }
  const trimmed = existing.trimEnd();
  return trimmed === "" ? `${block}\n` : `${trimmed}\n\n${block}\n`;
}

function upsertJsonConfig(
  existingText: string,
  command: string,
  args: ReadonlyArray<string>,
): string {
  let root: JsonObject = {};
  if (existingText.trim() !== "") {
    const parsed: unknown = JSON.parse(existingText);
    if (!isJsonObject(parsed)) {
      throw new Error("Existing MCP config is not a JSON object");
    }
    root = { ...parsed };
  }
  const existingServers: JsonObject = isJsonObject(root["mcpServers"])
    ? { ...root["mcpServers"] }
    : {};
  existingServers[SERVER_KEY] = { command, args: [...args] };
  root["mcpServers"] = existingServers;
  return `${JSON.stringify(root, null, 2)}\n`;
}

/** Installs the local stdio `cloud-agents mcp` entry into a client's config with zero tokens written. */
export function installMcpClient(client: McpClientName, options: InstallOptions): InstallResult {
  const repoDir = resolve(options.repoDir);
  const cliEntry = join(repoDir, "cli", "cloud-agents.ts");
  const command = "node";
  const args = [cliEntry, "mcp"];
  if (options.readOnly === true) {
    args.push("--read-only");
  }
  if (options.noApprovals === true) {
    args.push("--no-approvals");
  }
  const configPath = configPathFor(client, options);
  const dryRun = options.dryRun === true;

  const targetPath =
    existsSync(configPath) && lstatSync(configPath).isSymbolicLink()
      ? realpathSync(configPath)
      : configPath;
  const existing = existsSync(targetPath) ? readFileSync(targetPath, "utf8") : "";
  const fileMode = existsSync(targetPath) ? statSync(targetPath).mode & 0o777 : 0o600;
  const nextContent =
    client === "codex"
      ? upsertCodexToml(existing, command, args)
      : upsertJsonConfig(existing, command, args);

  if (!dryRun) {
    const dir = dirname(targetPath);
    mkdirSync(dir, { recursive: true });
    const tmpPath = join(
      dir,
      `.${basename(targetPath)}.${process.pid}.${randomBytes(8).toString("hex")}.tmp`,
    );
    const flags = fsConstants.O_CREAT | fsConstants.O_EXCL | fsConstants.O_WRONLY;
    let fd: number | undefined;
    try {
      fd = openSync(tmpPath, flags, fileMode);
      writeFileSync(fd, nextContent, "utf8");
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

  return {
    client,
    configPath,
    written: !dryRun,
    dryRun,
    command,
    args,
  };
}

export function runMcpInstall(argv: Array<string>, defaultRepoDir: string): void {
  const args = [...argv];
  let detectOnly = false;
  let dryRun = false;
  let readOnly = false;
  let noApprovals = false;
  let scope: "user" | "project" = "user";
  let repoDir = defaultRepoDir;
  const requestedClients: Array<McpClientName> = [];

  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === "--detect") {
      detectOnly = true;
    } else if (arg === "--dry-run") {
      dryRun = true;
    } else if (arg === "--read-only") {
      readOnly = true;
    } else if (arg === "--no-approvals") {
      noApprovals = true;
    } else if (arg === "--client") {
      const value = args[++i];
      if (!value || !isMcpClientName(value)) {
        throw new Error(`--client must be one of: ${MCP_CLIENTS.join(", ")}`);
      }
      requestedClients.push(value);
    } else if (arg === "--scope") {
      const value = args[++i];
      if (value !== "user" && value !== "project") {
        throw new Error("--scope must be user or project");
      }
      scope = value;
    } else if (arg === "--repo") {
      const value = args[++i];
      if (!value) {
        throw new Error("--repo needs a directory path");
      }
      repoDir = resolve(value);
    } else if (arg === "--help" || arg === "-h") {
      console.log(
        "usage: cloud-agents mcp install [--detect] [--client claude|codex|cursor|pi|antigravity] [--scope user|project] [--read-only] [--no-approvals] [--dry-run] [--repo <dir>]",
      );
      return;
    } else {
      throw new Error(`Unknown option: ${arg}`);
    }
  }

  if (detectOnly) {
    const detected = detectClients();
    for (const item of detected) {
      console.log(
        `${item.client.padEnd(12)} ${item.detected ? "detected" : "missing "}  ${item.configPath} (${item.reason})`,
      );
    }
    return;
  }

  const targets =
    requestedClients.length > 0
      ? requestedClients
      : detectClients()
          .filter((item) => item.detected)
          .map((item) => item.client);

  if (targets.length === 0) {
    console.log(
      `No supported MCP clients detected automatically. Pass --client <${MCP_CLIENTS.join("|")}> to install explicitly.`,
    );
    return;
  }

  for (const client of targets) {
    const result = installMcpClient(client, { repoDir, scope, dryRun, readOnly, noApprovals });
    console.log(
      `${dryRun ? "[dry-run] Would configure" : "Configured"} ${result.client} at ${result.configPath} -> ${result.command} ${result.args.join(" ")} (zero tokens written)`,
    );
  }
}
