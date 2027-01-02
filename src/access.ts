import { createRemoteJWKSet, decodeJwt, jwtVerify } from "jose";
import type { JWTVerifyGetKey } from "jose";
import type { AuthPrincipal, UserRecord } from "./auth.ts";
import { formatError } from "./parse.ts";

export type AccessSettings = {
  teamDomain: string;
  audience: string;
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

export function normalizeAccessTeamDomain(raw: string): string {
  return raw
    .trim()
    .replace(/^https?:\/\//i, "")
    .replace(/\/+$/, "");
}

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
