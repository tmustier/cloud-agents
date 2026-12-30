/**
 * Pure multi-user identity, tenant naming, and token hashing helpers.
 */

export type UserRole = "admin" | "member";

export type AuthPrincipal = {
  owner: string;
  role: UserRole;
  tokenId?: string;
  sessionId?: string;
  sessionExpiresAt?: number;
  authMode?: "token" | "access" | "session";
};

export type UserRecord = {
  owner: string;
  displayName: string;
  /** Lower case. Who Cloudflare Access signs in with it is this user on the page. */
  email?: string;
  slackUserId?: string;
  role: UserRole;
  createdAt: number;
  disabledAt?: number;
};

export type TokenRecord = {
  id: string;
  owner: string;
  label: string;
  createdAt: number;
  revokedAt?: number;
  lastUsedAt?: number;
};

const VALID_OWNER = /^[a-z0-9][a-z0-9._-]{0,31}$/;
const RESERVED_OWNERS = new Set(["control", "directory", "admin", "system", "owner", "default"]);

/**
 * Validates and normalizes an owner identifier (e.g. `alice`, `bob.smith`).
 */
export function normalizeOwnerId(raw: string): string {
  const normalized = raw.trim().toLowerCase();
  if (!VALID_OWNER.test(normalized) || RESERVED_OWNERS.has(normalized)) {
    throw new Error(`Invalid owner id: "${raw}"`);
  }
  return normalized;
}

const VALID_EMAIL = /^[^\s@,]+@[^\s@,]+$/;

/** `raw` in lower case; throws when it is no email address. */
export function normalizeEmail(raw: string): string {
  const email = raw.trim().toLowerCase();
  if (!VALID_EMAIL.test(email) || email.length > 254) {
    throw new Error(`Invalid email: "${raw}"`);
  }
  return email;
}

/**
 * Maps an owner id to its isolated Control Durable Object name.
 * Keeps `defaultOwner` on `"control"` so existing personal deployments preserve stored OAuth grants and credentials.
 */
export function controlNameForOwner(owner: string, defaultOwner: string): string {
  return owner === defaultOwner ? "control" : `owner:${owner}`;
}

/**
 * The `Directory` object that holds only the search index of `owner`. It can be made again from the transcripts, so it is
 * kept apart from `Control`, whose storage it can then never fill. It has no class of its own because Cloudflare refuses
 * to deploy an earlier release that lacks a class with objects, so there would be no going back.
 */
export const searchNameForOwner = (owner: string): string => `search:${owner}`;

/**
 * Recovers the owner id from a Control Durable Object's `ctx.id.name`.
 */
export function controlOwnerFromName(doName: string | undefined, defaultOwner: string): string {
  if (doName !== undefined && doName.startsWith("owner:") && doName.length > "owner:".length) {
    return doName.slice("owner:".length);
  }
  return defaultOwner;
}

/**
 * SHA-256 hex digest of an API or runner bearer token (raw tokens are never stored in SQLite).
 */
export async function hashToken(rawToken: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(rawToken));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/**
 * Generates a high-entropy bearer token with a human-recognizable prefix.
 */
export function generateBearerToken(prefix = "ca"): string {
  const bytes = new Uint8Array(24);
  crypto.getRandomValues(bytes);
  const hex = [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
  return `${prefix}_${hex}`;
}

/**
 * Extracts a bearer token from an Authorization header.
 */
export function extractBearerToken(header: string | null): string | undefined {
  if (!header) {
    return undefined;
  }
  const match = /^Bearer\s+(\S+)$/.exec(header.trim());
  return match?.[1];
}

export function timingSafeEqualStrings(a: string, b: string): boolean {
  const bytesA = new TextEncoder().encode(a);
  const bytesB = new TextEncoder().encode(b);
  if (bytesA.byteLength !== bytesB.byteLength) {
    return false;
  }
  let diff = 0;
  for (let i = 0; i < bytesA.byteLength; i++) {
    diff |= (bytesA[i] ?? 0) ^ (bytesB[i] ?? 0);
  }
  return diff === 0;
}
