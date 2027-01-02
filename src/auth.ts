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

export function normalizeOwnerId(raw: string): string {
  const normalized = raw.trim().toLowerCase();
  if (!VALID_OWNER.test(normalized) || RESERVED_OWNERS.has(normalized)) {
    throw new Error(`Invalid owner id: "${raw}"`);
  }
  return normalized;
}

const VALID_EMAIL = /^[^\s@,]+@[^\s@,]+$/;

export function normalizeEmail(raw: string): string {
  const email = raw.trim().toLowerCase();
  if (!VALID_EMAIL.test(email) || email.length > 254) {
    throw new Error(`Invalid email: "${raw}"`);
  }
  return email;
}

// Existing deployments keep their OAuth grants and credentials in the object named `control`.
export function controlNameForOwner(owner: string, defaultOwner: string): string {
  return owner === defaultOwner ? "control" : `owner:${owner}`;
}

// Cloudflare refuses to deploy a release that lacks a class with objects, so a class of its own for the search index
// would block rolling back to a release before it.
export const searchNameForOwner = (owner: string): string => `search:${owner}`;

export function controlOwnerFromName(doName: string | undefined, defaultOwner: string): string {
  if (doName !== undefined && doName.startsWith("owner:") && doName.length > "owner:".length) {
    return doName.slice("owner:".length);
  }
  return defaultOwner;
}

export async function hashToken(rawToken: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(rawToken));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export function generateBearerToken(prefix = "ca"): string {
  const bytes = new Uint8Array(24);
  crypto.getRandomValues(bytes);
  const hex = [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
  return `${prefix}_${hex}`;
}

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
