import { createRemoteJWKSet, decodeJwt, jwtVerify } from "jose";
import type { JWTVerifyGetKey } from "jose";
import type { AuthPrincipal, UserRecord } from "./auth.ts";
import { formatError } from "./parse.ts";

export type AccessSettings = {
  teamDomain: string;
  audience: string;
  /** Lower case. Who signs in with one of these and is no member is the deployment's owner. */
  emails: ReadonlySet<string>;
};

const keySets = new Map<string, JWTVerifyGetKey>();

function accessKeys(teamDomain: string): JWTVerifyGetKey {
  let keys = keySets.get(teamDomain);
  if (keys === undefined) {
    keys = createRemoteJWKSet(new URL(`https://${teamDomain}/cdn-cgi/access/certs`));
    keySets.set(teamDomain, keys);
  }
  return keys;
}

/** Strips an accidental scheme or trailing slash from an Access team domain. */
export function normalizeAccessTeamDomain(raw: string): string {
  return raw
    .trim()
    .replace(/^https?:\/\//i, "")
    .replace(/\/+$/, "");
}

/** Undefined unless every setting is there, so a half-configured Worker lets nobody in. */
export function accessSettings(of: {
  teamDomain: string;
  audience: string;
  emails: string;
}): AccessSettings | undefined {
  const teamDomain = normalizeAccessTeamDomain(of.teamDomain);
  const audience = of.audience.trim();
  const emails = new Set(
    of.emails
      .split(",")
      .map((email) => email.trim().toLowerCase())
      .filter((email) => email !== ""),
  );
  return teamDomain === "" || audience === "" || emails.size === 0
    ? undefined
    : { teamDomain, audience, emails };
}

/**
 * When the sign-in that `request` comes with ends, in milliseconds; undefined for one that comes with a token
 * instead. Read only after the request was let in, as this doesn't check who signed it.
 */
export function signedInUntil(request: Request): number | undefined {
  const token = request.headers.get("cf-access-jwt-assertion");
  if (token === null) {
    return undefined;
  }
  try {
    const { exp } = decodeJwt(token);
    return exp === undefined ? undefined : exp * 1000;
  } catch {
    return undefined;
  }
}

/** The email, in lower case, of whom Cloudflare Access signed in for `request`, by the token it signed. */
export async function accessEmail(
  request: Request,
  settings: AccessSettings,
  keys: JWTVerifyGetKey = accessKeys(settings.teamDomain),
): Promise<string | undefined> {
  const token = request.headers.get("cf-access-jwt-assertion");
  if (token === null) {
    return undefined;
  }
  try {
    const { payload } = await jwtVerify(token, keys, {
      algorithms: ["RS256"],
      issuer: `https://${settings.teamDomain}`,
      audience: settings.audience,
      requiredClaims: ["exp"],
    });
    return typeof payload["email"] === "string" ? payload["email"].toLowerCase() : undefined;
  } catch (error) {
    // oxlint-disable-next-line no-console -- Cloudflare Workers Observability ingests structured JSON from console.log.
    console.log(JSON.stringify({ event: "access_refused", error: formatError(error) }));
    return undefined;
  }
}

/**
 * Who the person signed in as `email` is on the page: the member with that email, or the deployment's owner for an
 * allowed email no member has. Nobody for a disabled member and for any other email.
 */
export function pagePrincipal(
  email: string,
  member: Pick<UserRecord, "owner" | "role" | "disabledAt"> | undefined,
  settings: Pick<AccessSettings, "emails">,
  deploymentOwner: string,
): AuthPrincipal | undefined {
  if (member !== undefined) {
    return member.disabledAt === undefined ? { owner: member.owner, role: member.role } : undefined;
  }
  return settings.emails.has(email) ? { owner: deploymentOwner, role: "admin" } : undefined;
}
