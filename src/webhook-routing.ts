import { normalizeOwnerId } from "./auth";
import type { UserRecord } from "./auth";

const denied = () => Response.json({ error: "unauthorised" }, { status: 401 });

/** Has `deliver` take a request whose address names an owner, if there is one of that name; it checks who asks. */
export async function routeToOwner(
  segment: string,
  defaultOwner: string,
  lookup: (owner: string) => Promise<Pick<UserRecord, "owner" | "disabledAt"> | undefined>,
  deliver: (owner: string) => Promise<Response>,
): Promise<Response> {
  let owner: string;
  try {
    owner = decodeURIComponent(segment);
    if (owner !== defaultOwner && normalizeOwnerId(owner) !== owner) {
      return denied();
    }
  } catch {
    return denied();
  }
  if (owner !== defaultOwner) {
    const user = await lookup(owner);
    if (user?.owner !== owner || user.disabledAt !== undefined) {
      return denied();
    }
  }
  return deliver(owner);
}
