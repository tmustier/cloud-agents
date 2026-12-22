import { createRemoteJWKSet, jwtVerify } from "jose";
import type { JWTVerifyGetKey } from "jose";
import { formatError } from "./parse";

export type AccessSettings = {
  teamDomain: string;
  audience: string;
  /** Lower case. */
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

/** Undefined unless every setting is there, so a half-configured Worker lets nobody in. */
export function accessSettings(of: {
  teamDomain: string;
  audience: string;
  emails: string;
}): AccessSettings | undefined {
  const emails = new Set(
    of.emails
      .split(",")
      .map((email) => email.trim().toLowerCase())
      .filter((email) => email !== ""),
  );
  return of.teamDomain === "" || of.audience === "" || emails.size === 0
    ? undefined
    : { teamDomain: of.teamDomain, audience: of.audience, emails };
}

/** The allowed person Cloudflare Access signed in for `request`, by the token it signed. */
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
    const email = typeof payload["email"] === "string" ? payload["email"].toLowerCase() : undefined;
    return email !== undefined && settings.emails.has(email) ? email : undefined;
  } catch (error) {
    // oxlint-disable-next-line no-console -- Cloudflare Workers Observability ingests structured JSON from console.log.
    console.log(JSON.stringify({ event: "access_refused", error: formatError(error) }));
    return undefined;
  }
}
