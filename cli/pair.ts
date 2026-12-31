import { spawn } from "node:child_process";
import type { JsonObject } from "@earendil-works/pi-durable";
import { renderQrTerminal } from "./qr.ts";

const ANSI_ESCAPE =
  // oxlint-disable-next-line no-control-regex -- intentionally stripping terminal escape sequences.
  /\u001b(?:\[[0-?]*[ -/]*[@-~]|\][^\u0007\u001b]*(?:\u0007|\u001b\\)|[@-Z\\-_])/g;
// oxlint-disable-next-line no-control-regex -- intentionally stripping ASCII control characters.
const ASCII_CONTROL = /[\u0000-\u001f\u007f]+/g;

function sanitizeSessionLabel(raw: string | undefined, fallback = "browser"): string {
  if (raw === undefined) {
    return fallback;
  }
  const cleaned = raw
    .replaceAll(ANSI_ESCAPE, "")
    .replaceAll(ASCII_CONTROL, "")
    .trim()
    .slice(0, 120);
  return cleaned === "" ? fallback : cleaned;
}

export type ApiHelpers = {
  apiObject: (method: string, path: string, body?: unknown) => Promise<JsonObject>;
  apiArray: (method: string, path: string) => Promise<Array<JsonObject>>;
};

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

function openBrowser(url: string): boolean {
  const [command, args] =
    process.platform === "darwin"
      ? ["open", [url]]
      : process.platform === "win32"
        ? ["cmd", ["/c", "start", "", url]]
        : ["xdg-open", [url]];
  try {
    const child = spawn(command, args, { stdio: "ignore", detached: true });
    child.unref();
    return true;
  } catch {
    return false;
  }
}

export async function runPair(
  rawArgs: Array<string>,
  { apiObject }: Pick<ApiHelpers, "apiObject">,
): Promise<void> {
  const args = [...rawArgs];
  const open = takeFlag(args, "--open");
  const showQr = takeFlag(args, "--qr");
  const noQr = takeFlag(args, "--no-qr");
  const revokeAll = takeFlag(args, "--revoke-all");
  const label = takeOption(args, "--label");
  const owner = takeOption(args, "--owner");
  const unknown = args.find((arg) => arg.startsWith("--"));
  if (unknown !== undefined) {
    throw new Error(`Unknown option ${unknown}`);
  }
  if (args.length > 0) {
    throw new Error("usage: cloud-agents pair [--open] [--qr] [--label <name>] [--revoke-all]");
  }

  if (revokeAll) {
    const query = owner ? `?owner=${encodeURIComponent(owner)}` : "";
    const result = await apiObject("DELETE", `/sessions${query}`);
    const count = typeof result["revoked"] === "number" ? result["revoked"] : 0;
    console.log(
      `Revoked ${count} browser ${count === 1 ? "session" : "sessions"} for ${String(result["owner"] ?? owner ?? "you")}.`,
    );
    return;
  }

  const payload: Record<string, string> = {};
  if (label !== undefined) {
    payload["label"] = label;
  }
  if (owner !== undefined) {
    payload["owner"] = owner;
  }
  const created = await apiObject("POST", "/pair", payload);
  const pairUrl = String(created["pairUrl"] ?? "");
  const backupCode = String(created["backupCode"] ?? "");
  const expiresAt = typeof created["expiresAt"] === "number" ? created["expiresAt"] : undefined;
  const minutesLeft =
    expiresAt === undefined ? 10 : Math.max(1, Math.round((expiresAt - Date.now()) / 60_000));

  if (open) {
    if (openBrowser(pairUrl)) {
      console.log("Opened pairing link in your browser.");
    } else {
      console.log("Could not open a browser automatically. Open this link manually:");
    }
  }
  console.log(`Pair URL:    ${pairUrl}`);
  console.log(`Backup code: ${backupCode}  (for iPhone Home Screen app or manual sign-in)`);
  console.log(`Expires:     in ~${minutesLeft} min (single-use)`);

  if (showQr || !noQr) {
    console.log("");
    console.log("Scan with your phone camera:");
    console.log(renderQrTerminal(pairUrl));
  }
}

export async function runSessions(rawArgs: Array<string>, helpers: ApiHelpers): Promise<void> {
  const args = [...rawArgs];
  const verb = args[0];
  if (verb === "revoke") {
    const rest = args.slice(1);
    const all = takeFlag(rest, "--all");
    const owner = takeOption(rest, "--owner");
    if (all) {
      if (rest.length > 0) {
        throw new Error("usage: cloud-agents sessions revoke --all [--owner <owner>]");
      }
      const query = owner ? `?owner=${encodeURIComponent(owner)}` : "";
      const result = await helpers.apiObject("DELETE", `/sessions${query}`);
      const count = typeof result["revoked"] === "number" ? result["revoked"] : 0;
      console.log(`Revoked ${count} browser ${count === 1 ? "session" : "sessions"}.`);
      return;
    }
    const id = rest[0];
    if (!id || rest.length !== 1) {
      throw new Error("usage: cloud-agents sessions revoke <id|--all>");
    }
    await helpers.apiObject("DELETE", `/sessions/${encodeURIComponent(id)}`);
    console.log(`Revoked session ${id}`);
    return;
  }

  const listArgs = verb === "ls" ? args.slice(1) : args;
  const owner = takeOption(listArgs, "--owner");
  if (listArgs.length > 0) {
    throw new Error("usage: cloud-agents sessions [ls] [--owner <owner>] | revoke <id|--all>");
  }
  const query = owner ? `?owner=${encodeURIComponent(owner)}` : "";
  const sessions = await helpers.apiArray("GET", `/sessions${query}`);
  if (sessions.length === 0) {
    console.log("No browser sessions.");
    return;
  }
  const now = Date.now();
  for (const s of sessions) {
    const revokedAt = typeof s["revokedAt"] === "number" ? s["revokedAt"] : undefined;
    const expiresAt = typeof s["expiresAt"] === "number" ? s["expiresAt"] : 0;
    const state = revokedAt !== undefined ? "revoked" : expiresAt <= now ? "expired" : "active";
    const lastUsed =
      typeof s["lastUsedAt"] === "number"
        ? new Date(s["lastUsedAt"]).toISOString().slice(0, 16)
        : "never";
    const safeLabel = sanitizeSessionLabel(
      typeof s["label"] === "string" ? s["label"] : String(s["label"]),
    );
    console.log(
      `${String(s["id"])}\t[${state}]\towner=${String(s["owner"])}\tlabel=${safeLabel}\tlastUsed=${lastUsed}`,
    );
  }
}
